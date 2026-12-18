import { randomUUID } from 'node:crypto';
import { currentScope, removalScope, type RemovalScope } from './removal.js';
import { changeQuestion, names, type PendingChange } from './inventory.js';
import type { Lead } from '../lead.js';
import { selectNextQuestion } from '../requirements/nextQuestion.js';
import { numberWithoutStreet } from '../requirements/evaluateRequirements.js';
import type { NextQuestion, RequirementEvaluation } from '../requirements/types.js';
import { sameRequirement, type ConversationEvent } from './conversationEvents.js';
import { oneFridge, type PossibleItem, type Reply } from './targetedReply.js';
import { answerQuestion, type TurnSignals } from './turnSignals.js';
import type { ServiceTopic } from './services.js';
import type { ItemCharacteristics } from '../furnitureTypes.js';
import { hasNamedDeferral, outstandingLabel } from './deferral.js';

type Ref = NextQuestion['requirements'][number];
type FollowUp =
  | { kind: 'change'; text: string }
  | { kind: 'regular'; itemIndex: number; text: string }
  | { kind: 'retry'; targets: Ref[]; text: string }
  | { kind: 'inclusion'; type: PossibleItem; text: string; retried: boolean };

export interface ConversationState {
  followUp?: FollowUp;
  deferred: Ref[];
  // A known street stays visible. Resuming a postponed question cannot satisfy it.
  pendingHouseNumbers?: ('pickup' | 'dropoff')[];
  possibleItems: PossibleItem[];
  possibleCharacteristics?: Partial<Record<PossibleItem, ItemCharacteristics>>;
  deferredItems: PossibleItem[];
  removalAsked?: boolean;
  serviceAsked?: boolean;
  serviceTopics?: ServiceTopic[];
  callbackTopics?: ServiceTopic[];
  callbackRequested?: boolean;
  cancellationRequested?: boolean;
  pendingChange?: PendingChange;
  removalScope?: RemovalScope;
}

function retryQuestion(lead: Lead, first: Ref, original: string): string {
  const side = first.id.startsWith('pickup.') ? 'האיסוף' : 'הפריקה';
  const label = first.id.split('.')[1];
  if (label === 'city') return 'נתחיל בשם העיר. באיזו עיר נקודת ' + side + '?';
  if (label === 'address') {
    const stop = first.id.startsWith('pickup.') ? 'pickup' : 'dropoff';
    return lead.conversation?.pendingHouseNumbers?.includes(stop) || numberWithoutStreet(lead.moveDetails[stop].address)
      ? 'אפשר לכתוב רק את שם הרחוב של ' + side + '?' : 'אפשר לכתוב רק רחוב ומספר בית לכתובת ' + side + '?';
  }
  if (label === 'houseNumber') return 'אפשר לציין את מספר הבית ב' + side.slice(1) + '?';
  if (label === 'floor') return 'אפשר לציין את קומת ' + side + ' במספר, למשל 0 לקומת קרקע?';
  if (label === 'elevator') return 'יש מעלית בכתובת ' + side + '? אפשר לענות כן או לא.';
  switch (first.id) {
    case 'items': return 'אפשר להתחיל בפריט אחד שצריך להעביר. מהו?';
    case 'requestedDate': return 'לא הצלחתי לזהות תאריך הובלה ברור. אפשר לשלוח תאריך מלא בפורמט יום/חודש/שנה?';
    case 'item.size':
      if (oneFridge(lead, first)) return 'מה הכי מתאים למקרר שלך: קטן, רגיל, גדול או ארבע דלתות? אפשר גם למסור מידות.';
      return 'כדי שנזהה את הפריט הנכון, אפשר לציין איזה פריט ולכתוב את המידות שלו בסנטימטרים?';
    case 'item.photo': return 'אם אין תמונה אפשר להגיד שאין, או לכתוב את המידות בסנטימטרים.';
    case 'item.quantity': return 'כמה פריטים מהסוג הזה יש בסך הכול? גם הערכה תעזור.';
    case 'item.width': case 'item.height': case 'item.depth':
      return 'אפשר לכתוב כל מידה לצד השם שלה, למשל ״רוחב 70״. ' + original;
    default: return 'אפשר להשלים את הפרט הזה או להגיד שנחזור אליו בהמשך. ' + original;
  }
}

function sameTargets(a: Ref[], b: Ref[]) {
  return a.length === b.length && a.every((ref, index) => sameRequirement(ref, b[index]));
}

// Select from the validated remainder. Skipping a question never changes the
// underlying requirements, their availability, readiness or pricing policies.
export function planTurn(
  lead: Lead, evaluation: RequirementEvaluation, previous: NextQuestion | undefined,
  events: ConversationEvent[], reply: Reply, signals: TurnSignals, text: string,
): string | undefined {
  const memory: ConversationState = lead.conversation ?? { deferred: [], possibleItems: [], deferredItems: [] };
  const prior = memory.followUp?.text === previous?.text ? memory.followUp : undefined;
  delete memory.followUp;
  const missing = (ref: Ref) => evaluation.requirements.some(result =>
    sameRequirement(ref, result) && result.status === 'MISSING' && result.question);
  memory.deferred = memory.deferred.filter(missing);
  const asked = previous?.requirements ?? [];
  const remaining = asked.filter(missing);
  const deferred = events.flatMap(event => event.type === 'CUSTOMER_WILL_CONFIRM_LATER' ? event.requirements : []);
  const answer = answerQuestion(signals);
  let message = answer;
  function postpone(refs: Ref[]) {
    for (const ref of refs) {
      if (!memory.deferred.some(other => sameRequirement(ref, other))) memory.deferred.push(ref);
    }
  }
  postpone(deferred);
  function choose() {
    return selectNextQuestion(evaluation.requirements.map(result =>
      memory.deferred.some(ref => sameRequirement(ref, result)) ? { ...result, question: null } : result));
  }
  let next = choose();
  // Reopen only when invited. Filtering a satisfied field above never
  // reopens other deferred fields as a side effect.
  const resume = /^(?:(?:אפשר |בואו? )?(?:להמשיך|נמשיך|לחזור לזה|נחזור לזה)|(?:מה )?(?:עוד )?(?:חסר|צריך להשלים)|יש לי עכשיו את הפרטים)[?.!]?$/u.test(text.trim());
  if (!previous && (!next || next.requirements[0]?.id === 'items') && resume) {
    memory.deferred = [];
    memory.deferredItems = [];
    next = choose();
  }
  const selected = next?.requirements ?? [];
  const unchanged = asked.length > 0 && asked.every(ref => selected.some(other => sameRequirement(ref, other)));
  const dateClarification = events.some(event => event.type === 'DATE_CLARIFICATION_REQUIRED');
  const unrelated = events.some(event => event.type !== 'DATE_CLARIFICATION_REQUIRED') || signals.possible.length;
  const description = signals.informalSize;
  if (next && unchanged && !deferred.length && !signals.defer && !answer && (!unrelated || dateClarification || description)) {
    const first = next.requirements[0];
    const retry = prior?.kind === 'retry' && sameTargets(prior.targets, asked);
    const confirming = prior?.kind === 'regular' && prior.itemIndex === first.itemIndex;
    if (description && !confirming && oneFridge(lead, first)) {
      next.text = 'כשכתבת ' + description + ', התכוונת למקרר רגיל?';
      memory.followUp = { kind: 'regular', text: next.text, itemIndex: first.itemIndex! };
    } else if (confirming && reply.declinedCategory) {
      next.text = 'אז איזה תיאור מתאים יותר, קטן, גדול או ארבע דלתות? אפשר גם לכתוב מידות.';
      memory.followUp = { kind: 'retry', targets: next.requirements, text: next.text };
    } else if (retry || confirming) {
      postpone(remaining);
      next = choose();
      message = oneFridge(lead, first)
        ? 'השארתי את גודל המקרר לבדיקת בעל העסק. אפשר גם לשלוח רוחב, גובה ועומק בסנטימטרים.'
        : 'נשאיר את הפרט הזה פתוח. אפשר להשלים אותו בהמשך או לבקש בדיקה של בעל העסק.';
    } else {
      next.text = signals.choices && first.id === 'requestedDate'
        ? 'איזה מהימים עדיף לך? אפשר לכתוב תאריך מלא (יום/חודש/שנה). הזמינות תיבדק בנפרד.'
        : retryQuestion(lead, first, next.text);
      if (first.id.startsWith('pickup.') || first.id.startsWith('dropoff.')) next.requirements = [first];
      memory.followUp = { kind: 'retry', targets: next.requirements, text: next.text };
    }
  }
  // After answering a side request or excluding an item, resume with one
  // missing fact instead of repeating the same pair of location questions.
  const excluded = signals.inventory.some(item => item.action === 'exclude');
  const sideRequest = answer && (signals.requests.has('callback') || signals.requests.has('service'));
  if (next && unchanged && next.requirements.length > 1 && (excluded || sideRequest)) {
    const floor = excluded && next.requirements.find(ref => ref.id.endsWith('.floor'));
    const first = floor || next.requirements[0];
    if (first.id.startsWith('pickup.') || first.id.startsWith('dropoff.')) {
      next = { text: retryQuestion(lead, first, next.text), requirements: [first] };
    }
  }
  if (signals.photoWhy && next?.requirements[0].id === 'item.photo') {
    next.text = 'יש לך מידות, או שנמשיך בלי תמונה?';
  }
  const candidates = memory.possibleItems.filter(type => !memory.deferredItems.includes(type));
  if (memory.pendingChange) {
    const scope = memory.removalScope;
    if (memory.pendingChange.kind === 'remove' || memory.pendingChange.kind === 'clarify') {
      // Reissue each challenge for the final, enriched inventory. Any intervening
      // change discards the selection so an old answer cannot follow a shifted row.
      const valid = scope && currentScope(lead, scope);
      if (!valid) memory.pendingChange = { kind: 'clarify' };
      memory.removalScope = removalScope(lead, scope?.types ?? [], valid ? scope.targets : []);
    }
    const question = changeQuestion(memory.pendingChange, lead);
    // A delayed answer to a cancellation or handoff must expire with that prompt too.
    next = { text: question, requirements: [{ id: 'item.inclusion' }],
      confirmationId: memory.removalScope?.confirmationId ?? randomUUID() };
    memory.followUp = { kind: 'change', text: question };
  } else if (memory.possibleItems.length && (!next || next.requirements[0]?.id === 'items')) {
    next = null;
    const otherTopic = deferred.length > 0 || (signals.defer && hasNamedDeferral(lead, text, previous, reply.extraction.intents));
    if (prior?.kind === 'inclusion' && prior.type === candidates[0] && !otherTopic && (prior.retried || signals.defer)) {
      memory.deferredItems.push(prior.type);
      candidates.shift();
      message = [message, 'נשאר לברר עם בעל העסק אם לכלול את ' + names[prior.type] + ' לפני הצעת מחיר.'].filter(Boolean).join(' ');
    }
    const candidate = candidates[0];
    if (candidate) {
      const retry = prior?.kind === 'inclusion' && prior.type === candidate && !otherTopic;
      const question = retry
        ? 'לכלול את ' + names[candidate] + ' בהובלה? אפשר לענות כן או לא.'
        : 'להעביר גם את ' + names[candidate] + '?';
      next = { text: question, requirements: [{ id: 'item.inclusion' }] };
      memory.followUp = { kind: 'inclusion', type: candidate, text: question, retried: retry };
    }
  }
  if (!next && previous && memory.deferred.length && !memory.pendingChange && !memory.possibleItems.length) {
    const outstanding = memory.deferred.filter(ref => !deferred.some(other => sameRequirement(ref, other)));
    if (outstanding.length && prior?.kind !== 'retry' && prior?.kind !== 'regular') {
      message = [message, 'נשאר להשלים את ' + outstandingLabel(outstanding) + '. אפשר לעדכן כשיהיו פרטים.'].filter(Boolean).join(' ');
    }
  }
  if (memory.followUp || memory.deferred.length || memory.pendingHouseNumbers?.length || memory.possibleItems.length || memory.removalAsked
    || memory.callbackRequested || memory.serviceAsked || memory.cancellationRequested) {
    lead.conversation = memory;
  } else delete lead.conversation;
  evaluation.nextQuestion = next;
  return message;
}
