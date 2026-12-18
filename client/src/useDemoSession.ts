import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DemoApiError, demoRequest, ownerAction, ownerPricing, ownerRequest,
  type DemoSnapshot, type OwnerAction, type OwnerSnapshot,
} from './api';

function hasProgress(state: DemoSnapshot | null, owner: OwnerSnapshot | null): boolean {
  if (!state) return false;
  const move = state.lead.moveDetails;
  return !!(state.lead.messages.length || state.quote || state.lead.status !== 'COLLECTING_INFORMATION'
    || move.items.length || Object.values(move.pickup).some(value => value !== null)
    || Object.values(move.dropoff).some(value => value !== null) || move.requestedDate || move.requestedTime
    || move.specialAccessNotes || owner?.reviews.length || owner?.pricingEvaluation);
}

type Operation = 'initial' | 'refresh' | 'reconnect' | 'send' | 'accept' | 'reset' | 'owner';
type Snapshot = { customer: DemoSnapshot; owner: OwnerSnapshot | null; minRevision: number };
type Update = { leadId: string; revision: number };
const channelName = 'moving-demo-session';
const stale = () => new DemoApiError('STALE_REVIEW', 'הפנייה השתנתה. רעננו את המידע לפני הפעולה הבאה.');
const replaced = () => new DemoApiError('SESSION_EXPIRED', 'ההדגמה הקודמת הסתיימה או הוחלפה. התחילו הדגמה חדשה.');

function checkIdentity(customer: DemoSnapshot, expected?: string) {
  const id = customer?.lead?.id;
  if (!id || (expected && expected !== id) || (customer.quote && customer.quote.leadId !== id)) throw replaced();
}

function sameQuote(a: DemoSnapshot['quote'], b: DemoSnapshot['quote']) {
  return a?.id === b?.id && a?.version === b?.version && a?.approvedAmount === b?.approvedAmount;
}

function confirmSnapshot(owner: OwnerSnapshot, previous: Snapshot | null, posted?: DemoSnapshot): Snapshot {
  const customer = owner.customer;
  checkIdentity(customer, previous?.customer.lead.id);
  const quote = owner.currentQuote;
  if (!Number.isSafeInteger(owner.revision) || owner.revision < (previous?.minRevision ?? 0)
    || !sameQuote(quote ?? undefined, customer.quote) || quote?.status !== customer.quote?.status
    || (quote && quote.leadId !== customer.lead.id)) throw stale();
  // The server projects the same customer object in both endpoints. Never pair
  // a POST with an earlier transcript or a different decision from another tab.
  if (posted && (customer.lead.status !== posted.lead.status
    || customer.lead.messages.at(-1)?.id !== posted.lead.messages.at(-1)?.id
    || !sameQuote(customer.quote, posted.quote) || customer.quote?.status !== posted.quote?.status)) throw stale();
  return { customer, owner, minRevision: owner.revision };
}

// Serialize cookie-issuing reads across tabs. Never queue a user mutation
// behind another tab's work: it may already be stale when the lock is released.
async function coordinate(write: boolean, run: () => Promise<boolean>) {
  if (!navigator.locks) return run();
  return navigator.locks.request(channelName, { ifAvailable: write }, lock => {
    if (!lock) throw stale();
    return run();
  });
}

function openChannel() {
  // Embedded or privacy-restricted browsers can deny cross-tab messaging.
  try { return window.BroadcastChannel ? new window.BroadcastChannel(channelName) : null; }
  catch { return null; }
}

/** Both roles share one snapshot. Only explicit event handlers may issue POSTs. */
export function useDemoSession() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const state = snapshot?.customer ?? null;
  const owner = snapshot?.owner ?? null;
  const current = useRef<Snapshot | null>(null);
  const inFlight = useRef<symbol | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const [operation, setOperation] = useState<Operation | null>('initial');
  // A refresh may change what "yes" means. Keep the text, but never transfer
  // a draft to a different decision without an edit. A resumed quote has a new message.
  const promptId = state?.nextQuestion?.confirmationId
    ?? (state?.lead.status === 'QUOTE_SENT' ? state.lead.messages.at(-1)?.id : undefined);
  const [draft, setDraft] = useState<{ text: string; promptId?: string }>({ text: '' });
  const text = draft.text;
  const staleDraft = !!text.trim() && !!promptId && promptId !== draft.promptId;
  const setText = (value: string) => setDraft({ text: value, promptId });
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [failedSend, setFailedSend] = useState(false);
  const [knownAiUnavailable, setKnownAiUnavailable] = useState(false);
  const [notice, setNotice] = useState('');
  const [expired, setExpired] = useState(false);
  const [retryUntil, setRetryUntil] = useState(0);
  const [aiRetryUntil, setAiRetryUntil] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [confirmation, setConfirmation] = useState(false);
  const [recoveryVersion, setRecoveryVersion] = useState(0);
  const pending = operation === 'send' || operation === 'accept' || operation === 'reset' ? operation : null;
  const busy = operation !== null;
  const loading = operation === 'initial' || operation === 'reconnect';
  const needsRefresh = !!state && !owner && operation !== 'refresh';
  const retrySeconds = Math.max(0, Math.ceil((retryUntil - now) / 1000));
  const aiRetrySeconds = Math.max(0, Math.ceil((aiRetryUntil - now) / 1000));
  const messageCooldown = aiRetrySeconds > 0 && state?.lead.status !== 'HUMAN_HANDOFF';
  const blocked = busy || !owner || expired || confirmation || retrySeconds > 0;
  const confirmBeforeReset = hasProgress(state, owner) || !!text.trim();

  const commit = useCallback((value: Snapshot | null) => {
    current.current = value;
    setSnapshot(value);
  }, []);

  const handleError = useCallback((failure: unknown, {
    messageSubmission = false, readFailed = false, minRevision,
  }: { messageSubmission?: boolean; readFailed?: boolean; minRevision?: number } = {}) => {
    const error = failure instanceof DemoApiError ? failure : new DemoApiError('UNKNOWN', 'לא ניתן להשלים את הפעולה כרגע.');
    const { code, retryAfterSeconds } = error;
    setFailedSend(messageSubmission);
    setErrorCode(code);
    setError(error.message);
    if (['AI_BUDGET_EXHAUSTED', 'AI_WINDOW_CLOSED', 'AI_NOT_CONFIGURED'].includes(code)) setKnownAiUnavailable(true);
    if (retryAfterSeconds) {
      const receivedAt = Date.now();
      setNow(receivedAt);
      if (['AI_RATE_LIMITED', 'AI_BUSY'].includes(code)) setAiRetryUntil(receivedAt + retryAfterSeconds * 1000);
      if (['SESSION_RATE_LIMITED', 'SESSION_CAPACITY', 'RATE_LIMITED', 'PROTECTION_CAPACITY'].includes(code)) {
        setRetryUntil(receivedAt + retryAfterSeconds * 1000);
      }
    }
    if (code === 'SESSION_EXPIRED') {
      commit(null);
      setExpired(true);
      setNotice('');
    } else if (readFailed || ['STALE_REVIEW', 'ACTION_UNAVAILABLE', 'BUSY', 'NETWORK_ERROR', 'UNKNOWN'].includes(code)) {
      // A lost response may have committed on the server. Require a GET
      // before either role can act again, preserving the draft and transcript.
      const previous = current.current;
      if (previous) commit({ ...previous, owner: null, minRevision: minRevision ?? previous.minRevision });
    }
    setConfirmation(false);
  }, [commit]);

  const coolingDown = now < Math.max(retryUntil, aiRetryUntil);
  useEffect(() => {
    if (!coolingDown) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [retryUntil, aiRetryUntil, coolingDown]);

  const run = useCallback(async (
    expected: Snapshot | null, kind: Operation, mutate?: () => Promise<DemoSnapshot | OwnerSnapshot>,
  ): Promise<boolean> => {
    // Guard two clicks before React renders, plus handlers retained from a prior render.
    if (inFlight.current || current.current !== expected) return false;
    const id = Symbol(kind);
    inFlight.current = id;
    const active = () => inFlight.current === id;
    setOperation(kind);
    setConfirmation(false);
    setError('');
    setErrorCode('');
    setFailedSend(false);
    setNotice('');
    let posted: DemoSnapshot | undefined;
    try {
      return await coordinate(!!mutate, async () => {
        if (!active()) return false;
        const result = await mutate?.();
        if (!active()) return false;
        if (mutate && !result) throw stale();
        if (result && !('customer' in result)) {
          checkIdentity(result, kind === 'reset' ? undefined : expected?.customer.lead.id);
          if (kind === 'reset' && result.lead.id === expected?.customer.lead.id) throw stale();
          if (kind === 'accept' && !sameQuote(result.quote, expected?.customer.quote)) throw stale();
          posted = result;
          // A repeated affirmative on an already accepted quote is idempotent.
          const repeated = expected?.customer.quote?.status === 'ACCEPTED' && result.quote?.status === 'ACCEPTED'
            && result.lead.messages.at(-1)?.id === expected.customer.lead.messages.at(-1)?.id;
          const minRevision = kind === 'reset' ? 0 : (expected?.minRevision ?? 0) + (repeated ? 0 : 1);
          commit({ customer: result, owner: null, minRevision });
          setOperation('refresh');
          if (kind !== 'accept') setDraft({ text: '' });
          if (kind === 'reset') setNotice('התחלנו הדגמה חדשה. השיחה וההצעה הקודמות הוסרו.');
        }
        const next = result && 'customer' in result ? result : await ownerRequest();
        if (!active()) return false;
        const confirmed = confirmSnapshot(next, current.current, posted);
        if (kind === 'owner' && next.revision <= (expected?.minRevision ?? 0)) throw stale();
        commit(confirmed);
        setExpired(false);
        if (kind === 'reconnect') {
          setRecoveryVersion(value => value + 1);
          setNotice('המידע עודכן. שום הודעה או אישור לא נשלחו שוב.');
        }
        if (kind === 'refresh' && next.revision !== expected?.minRevision) setNotice('המידע מעודכן.');
        // Only invalidate other tabs. Never import business data from them.
        channel.current?.postMessage({ leadId: next.customer.lead.id, revision: next.revision });
        return true;
      });
    } catch (failure) {
      if (active()) {
        if (mutate && (posted || !(failure instanceof DemoApiError) || ['NETWORK_ERROR', 'UNKNOWN'].includes(failure.code))) {
          channel.current?.postMessage(null);
        }
        handleError(failure, { messageSubmission: kind === 'send' && !posted, readFailed: !mutate || !!posted });
      }
      return false;
    } finally {
      if (active()) {
        inFlight.current = null;
        setOperation(null);
      }
    }
  }, [commit, handleError]);

  useEffect(() => {
    let mounted = true;
    function invalidate(update?: Update) {
      const previous = current.current;
      if (!previous || !mounted) return;
      const differentLead = update && update.leadId !== previous.customer.lead.id;
      if (update && !differentLead && update.revision <= previous.minRevision) return;
      inFlight.current = null;
      setOperation(null);
      setNotice('');
      handleError(differentLead ? replaced() : stale(), { minRevision: update?.revision });
    }
    // A tab restored from the back/forward cache may have missed updates.
    function restored(event: PageTransitionEvent) {
      if (event.persisted) invalidate();
    }
    // StrictMode tears down the first effect before this microtask runs.
    queueMicrotask(() => { if (mounted) void run(null, 'initial'); });
    window.addEventListener('pageshow', restored);
    channel.current = openChannel();
    if (channel.current) {
      channel.current.onmessage = ({ data }) => {
        if (data === null) invalidate();
        else if (typeof data?.leadId === 'string' && Number.isSafeInteger(data.revision)) invalidate(data);
      };
    }
    return () => {
      mounted = false;
      inFlight.current = null;
      window.removeEventListener('pageshow', restored);
      channel.current?.close();
      channel.current = null;
    };
  }, [run, handleError]);

  async function send() {
    if (blocked || messageCooldown || staleDraft || !text.trim() || !state) return;
    const quote = !state.lead.conversation?.pendingChange && state.quote && ['SENT', 'ACCEPTED'].includes(state.quote.status) ? state.quote : undefined;
    await run(snapshot, 'send', () => demoRequest('/message', text, quote, state));
  }

  async function acceptQuote() {
    const quote = state?.quote;
    if (blocked || !state || state.lead.conversation?.pendingChange || !quote || quote.status !== 'SENT' || state.lead.status !== 'QUOTE_SENT' || quote.leadId !== state.lead.id) return;
    const ok = await run(snapshot, 'accept', () => demoRequest('/message', 'מאשר', quote));
    if (ok && text.trim() && current.current?.customer.quote?.status === 'ACCEPTED') {
      setNotice('אישור ההצעה נשלח. טיוטת ההודעה נשמרה ולא נשלחה.');
    }
  }

  async function act(action: OwnerAction) {
    if (blocked || !owner || action.leadId !== owner.customer.lead.id || action.revision !== owner.revision
      || ('pricingEvaluationId' in action && action.pricingEvaluationId !== owner.pricingEvaluation?.id)) return false;
    const allowed = {
      APPROVE: owner.actions.approve, ADJUST_PRICE: owner.actions.adjust,
      REQUEST_MORE_INFO: owner.actions.requestMoreInfo, TAKE_OVER_CONVERSATION: owner.actions.takeOver,
    };
    if (!allowed[action.action]) return false;
    return run(snapshot, 'owner', () => ownerAction(action));
  }

  async function recalculate() {
    if (blocked || !owner?.actions.recalculate) return false;
    return run(snapshot, 'owner', () => ownerPricing({ leadId: owner.customer.lead.id, revision: owner.revision }));
  }

  async function reset() {
    if (busy || expired || !owner || retrySeconds > 0) return;
    if (!confirmation && confirmBeforeReset) return;
    await run(snapshot, 'reset', () => demoRequest('/reset'));
  }

  function requestReset() {
    if (blocked || !state) return;
    if (confirmBeforeReset) setConfirmation(true);
    else void reset();
  }

  return {
    state, owner, text, setText, staleDraft, error, errorCode, failedSend, notice, expired, loading, needsRefresh,
    pending, confirmation, busy, blocked, retrySeconds, aiRetrySeconds,
    messageCooldown, knownAiUnavailable, recoveryVersion, send, acceptQuote,
    reset, requestReset, cancelReset: () => setConfirmation(false), act, recalculate,
    refresh: async () => !blocked && run(snapshot, 'refresh'),
    reconnect: async () => !busy && retrySeconds === 0 && run(snapshot, 'reconnect'),
  };
}
