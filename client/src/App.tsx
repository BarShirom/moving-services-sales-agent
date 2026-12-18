import { useLayoutEffect, useRef, useState } from 'react';
import { AgentBubble, ConversationMessages, Transcript } from './ConversationMessages';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import { OwnerView } from './OwnerView';
import { CustomerQuoteOverview } from './QuoteOverview';
import { useDemoSession } from './useDemoSession';
import { closedFallback } from './api';
import { statusLabel } from './leadPresentation';

const example = 'צריך להעביר מקרר גדול, שידה קטנה וכ-15 ארגזים מרמת גן לתל אביב. האיסוף ברחוב הדגמה 11, קומה 2 בלי מעלית.';
type Session = ReturnType<typeof useDemoSession>;

function processingUnavailable({ errorCode }: Session) {
  return ['AI_NOT_CONFIGURED', 'AI_WINDOW_CLOSED', 'AI_BUDGET_EXHAUSTED'].includes(errorCode);
}

/** Only a confirmed owner snapshot can direct a visitor to a pricing or quote action. */
function guidance(session: Session) {
  const { owner, busy, loading, expired, needsRefresh, retrySeconds, messageCooldown } = session;
  if (loading) return { text: 'מתחברים להדגמה…', short: 'מתחברים…' };
  if (busy) return { text: 'מעדכנים את פרטי ההדגמה…', short: 'מעדכנים…' };
  if (expired) return { text: 'ההדגמה הקודמת הסתיימה.', short: 'השיחה תמה' };
  if (needsRefresh) return { text: 'יש לרענן את השיחה כדי להמשיך.', short: 'נדרש רענון' };
  if (!owner) return { text: 'החיבור לשיחה לא הושלם.', short: 'אין חיבור' };
  const { customer: { lead, quote, nextQuestion }, actions } = owner;
  if (lead.status === 'HUMAN_HANDOFF') return { text: 'המשך הטיפול ידני מחוץ להדגמה.', short: 'טיפול ידני' };
  if (lead.status === 'LOST') return { text: 'הפנייה נסגרה.', short: 'הפנייה נסגרה' };
  if (lead.conversation?.pendingChange?.kind === 'clarify') return { text: 'ממתינים להבהרה מה להסיר מהרשימה.', short: 'בירור פריטים' };
  if (lead.conversation?.pendingChange) return { text: 'ממתינים לאישור השינוי מהלקוח.', short: 'בירור שינוי' };
  if (lead.status === 'WON' && quote?.status === 'ACCEPTED') {
    return { text: 'ההצעה אושרה. נותר לתאם את ההובלה.', short: 'לתיאום ידני' };
  }
  if (retrySeconds) return { text: 'יש להמתין לפני הפעולה הבאה.', short: 'נא להמתין' };
  if (lead.status === 'QUOTE_SENT' && quote?.status === 'SENT') {
    return { text: <>חזרו <b>ללקוח</b> ובדקו את ההצעה.</>, short: 'בדיקה כלקוח' };
  }
  if (actions.approve || actions.adjust) {
    return { text: <>עכשיו בדקו את המחיר <b>כבעל העסק</b>.</>, short: 'תור בעל העסק' };
  }
  if (actions.recalculate && !nextQuestion) {
    return { text: 'חשבו את המחיר מחדש כבעל העסק.', short: 'חישוב מחדש' };
  }
  if (processingUnavailable(session)) return { text: 'עיבוד ההודעות אינו זמין כרגע.', short: 'אין עיבוד כרגע' };
  if (messageCooldown) return { text: 'יש להמתין לפני שליחת הודעה נוספת.', short: 'נא להמתין' };
  if (!lead.messages.length) {
    return { text: <>מתחילים <b>כלקוח</b>. כתבו הודעה או נסו דוגמה.</>, short: 'התחילו כלקוח' };
  }
  if (owner.pendingOwnerQuestion) return { text: 'ענו לבעל העסק כלקוח.', short: 'ענו כלקוח' };
  if (nextQuestion) return { text: <>ענו לסוכן <b>כלקוח</b>.</>, short: 'ענו כלקוח' };
  return { text: 'השלימו את פרטי ההובלה כלקוח.', short: 'השלימו פרטים' };
}

function Feedback({ session }: { session: Session }) {
  const {
    error,
    errorCode,
    expired,
    needsRefresh,
    busy,
    state,
    retrySeconds,
    messageCooldown,
    aiRetrySeconds,
    failedSend,
    knownAiUnavailable,
    notice,
    reconnect,
  } = session;
  // Current recovery text already explains whether processing is closed,
  // unavailable or briefly busy. A generic heading is only for legacy errors.
  const showClosedHeading = error === closedFallback;
  return (
    <>
      {notice && (
        <p className="feedback" role="status">
          {notice}
        </p>
      )}
      {(expired || error || needsRefresh) && (
        <div className={'error-banner' + (expired ? ' session-recovery' : '')} role="alert">
          {expired && (
            <>
              <strong>תוקף ההדגמה הסתיים</strong>
              <p>השיחה וההצעה הקודמות אינן פעילות. טיוטה שלא נשלחה נשמרה.</p>
            </>
          )}
          {showClosedHeading && <strong>עיבוד ה-AI סגור</strong>}
          {errorCode !== 'SESSION_EXPIRED' && error && <p>{error}</p>}
          {failedSend && <p>הטיוטה נשמרה ולא נשלחה שוב אוטומטית.</p>}
          {needsRefresh && <p>יש לרענן את השיחה לפני שממשיכים. שום פעולה לא תישלח שוב.</p>}
          {(needsRefresh || !state) && (
            <button type="button" className="cta" disabled={busy || retrySeconds > 0} onClick={() => void reconnect()}>
              {expired ? 'התחלת הדגמה חדשה' : needsRefresh ? 'רענון השיחה' : 'ניסיון חיבור נוסף'}
            </button>
          )}
          {retrySeconds > 0 && <p>יש להמתין עוד {retrySeconds} שניות. לא ננסה שוב אוטומטית.</p>}
        </div>
      )}
      {knownAiUnavailable && !error && (
        <p className="feedback" role="status">
          בניסיון קודם עיבוד ה-AI לא היה זמין. איפוס אינו מחדש את התקציב המשותף.
        </p>
      )}
      {messageCooldown && (
        <p className="feedback" role="status">
          אפשר לנסות לשלוח שוב בעוד {aiRetrySeconds} שניות. לא ננסה שוב אוטומטית.
        </p>
      )}
    </>
  );
}

function customerStatus({ loading, expired, needsRefresh, state, pending }: Session, review: boolean) {
  if (loading) return 'מתחברים…';
  if (expired) return 'ההדגמה הסתיימה';
  if (needsRefresh) return 'נדרש רענון';
  if (!state) return 'אין חיבור';
  if (pending === 'send') return 'בעיבוד…';
  if (review) return 'ממתין למחיר';
  switch (state.lead.status) {
    case 'QUOTE_SENT': return 'הצעה לאישור';
    case 'WON': return 'ההצעה אושרה';
    case 'COLLECTING_INFORMATION': return 'תורך לענות';
    default: return statusLabel(state);
  }
}

function CustomerView({ session }: { session: Session }) {
  const {
    state,
    owner,
    text,
    setText,
    staleDraft,
    busy,
    pending,
    blocked,
    loading,
    needsRefresh,
    messageCooldown,
    send,
    acceptQuote,
  } = session;
  const input = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState(false);
  const status = state?.lead.status;
  const messages = state?.lead.messages ?? [];
  const confirmingChange = !!state?.lead.conversation?.pendingChange;
  const offering = !confirmingChange && status === 'QUOTE_SENT';
  const done = !confirmingChange && status === 'WON';
  const review = owner?.actions.adjust || owner?.actions.approve || (owner?.actions.recalculate && !state?.nextQuestion);
  const compact = !!(review || offering || done);
  const showComposer = !compact || editing || !!text;
  const photoRequested = state?.nextQuestion?.requirements.some(requirement => requirement.id === 'item.photo');
  const collecting = status === 'COLLECTING_INFORMATION' && !review;
  const waitingForAgent = collecting && (messageCooldown || processingUnavailable(session));
  const active = !blocked && (offering || (collecting && !waitingForAgent));
  const label = waitingForAgent && !blocked ? 'בהמתנה' : customerStatus(session, !!review);

  useLayoutEffect(() => {
    const area = input.current!;
    const resize = () => {
      area.style.height = 'auto';
      area.style.height = area.scrollHeight + area.offsetHeight - area.clientHeight + 'px';
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [text, showComposer]);
  useLayoutEffect(() => {
    setEditing(false);
  }, [state?.lead.id, messages.at(-1)?.id]);

  useLayoutEffect(() => {
    if (session.recoveryVersion > 0) document.getElementById('conversation')?.focus({ preventScroll: true });
  }, [session.recoveryVersion]);

  function loadDraft(value: string) {
    if (text.trim() || blocked) return;
    setText(value);
    input.current?.focus({ preventScroll: true });
  }
  return (
    <section className="panel customer" aria-labelledby="customerTitle">
      <div className="top">
        <div className="who">
          <span className="identity">
            <Icon name="user" />
          </span>
          <h2 id="customerTitle">הלקוח</h2>
        </div>
        <span className={'status' + (active ? ' act' : '')} role="status">
          {label}
        </span>
      </div>
      <Transcript key={state?.lead.id} lastId={messages.at(-1)?.id} busy={busy}>
        {state && (
          <>
            <AgentBubble>
              היי! מה צריך להעביר ומאיפה?
              {!messages.length && !text.trim() && (
                <button type="button" className="cta example-button" disabled={blocked} onClick={() => loadDraft(example)}>
                  טעינת הודעה לדוגמה
                </button>
              )}
            </AgentBubble>
            <ConversationMessages messages={messages} quote={state.quote} />
          </>
        )}
        {loading && <AgentBubble>טוענים את השיחה…</AgentBubble>}
        {pending === 'send' && (
          <>
            <div className="turn out">
              <div className="bubble">
                <span className="name">לקוח · בעיבוד</span>
                {text}
              </div>
            </div>
            <p className="processing" role="status">
              {status === 'HUMAN_HANDOFF' ? 'שומרים בשיחה הזמנית…' : 'הסוכן מעבד את ההודעה…'}
            </p>
          </>
        )}
        {status === 'HUMAN_HANDOFF' && (
          <p className="feedback">
            הודעות נוספות נשמרות רק בשיחת ההדגמה הזמנית. אין כאן צ׳אט עם נציג או חזרה אוטומטית לשיחה.
          </p>
        )}
        {photoRequested && (
          <div className="photo-help">
            <p>בהדגמה אין אפשרות להעלות תמונות. אפשר לציין שאין תמונה זמינה.</p>
            <button
              type="button"
              className="tool"
              disabled={blocked || !!text.trim()}
              onClick={() => loadDraft('אין לי כרגע')}
            >
              הכנסת תשובה: אין לי תמונה כרגע
            </button>
          </div>
        )}
        <Feedback session={session} />
      </Transcript>
      <div id="customerFoot">
        {state && !needsRefresh && !confirmingChange && (
          <CustomerQuoteOverview
            key={state.quote?.id}
            state={state}
            disabled={blocked}
            accepting={pending === 'accept'}
            onAccept={() => void acceptQuote()}
          />
        )}
        {compact && !text && (
          <div className="alternative">
            {review && <span className="waiting">המחיר בבדיקת בעל העסק</span>}
            <button
              type="button"
              className="link"
              disabled={blocked}
              aria-expanded={editing}
              aria-controls="composer"
              onClick={() => setEditing(!editing)}
            >
              {editing ? 'סגירת שדה ההודעה' : 'עדכון פרטים'}
            </button>
          </div>
        )}
        <form
          id="composer"
          className="composer"
          hidden={!showComposer}
          onSubmit={event => {
            event.preventDefault();
            void send();
          }}
        >
          {staleDraft && (
            <p className="feedback" id="draft-warning" role="status">
              השאלה השתנתה. הטיוטה נשמרה. ערכו אותה לפני השליחה.
            </p>
          )}
          <label className="sr" htmlFor="customer-message">
            הודעת הלקוח
          </label>
          <div className="dock">
            <textarea
              className="draft"
              ref={input}
              id="customer-message"
              value={text}
              onChange={event => setText(event.target.value)}
              maxLength={4000}
              disabled={blocked || !state}
              rows={1}
              placeholder="כתבו הודעה…"
              aria-describedby={staleDraft ? 'privacy draft-warning' : 'privacy'}
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <button type="submit" className="cta send-button" disabled={blocked || messageCooldown || staleDraft || !text.trim() || !state}>
              <Icon name="send" />
              {pending === 'send' ? 'מעבד…' : 'שליחה'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}

export default function App() {
  const session = useDemoSession();
  const guide = guidance(session);
  const { owner, state, error, blocked, pending, confirmation, busy, requestReset, reset, cancelReset } = session;
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Mobile browsers may resize only the visual viewport for the keyboard.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (!frame.current || viewport.scale !== 1) return;
      frame.current.style.setProperty('--room', viewport.height + 'px');
      frame.current.style.setProperty('--viewport-top', viewport.offsetTop + 'px');
      frame.current.classList.toggle('keyboard', viewport.height < window.innerHeight - 120);
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, []);
  return (
    <div id="frame" className="app-shell" dir="rtl" ref={frame}>
      <a className="skip-link" href="#conversation">
        דילוג לשיחה
      </a>
      <main id="demo">
        <header>
          <div className="brand">
            <span className="mark">
              <Icon name="truck" />
            </span>
            <h1>סוכן הובלות</h1>
            <span className="pill demo-label">הדגמה</span>
            <span className="pill short-guide" role="status">{guide.short}</span>
          </div>
          <button
            type="button"
            className="tool reset reset-button"
            aria-label="התחלה מחדש"
            disabled={(blocked && !confirmation) || !state}
            onClick={requestReset}
          >
            <Icon name="restart" />
            <span className="long">{pending === 'reset' ? 'מאפסים…' : 'התחלה מחדש'}</span>
          </button>
        </header>
        <p className="intro" role="status">{guide.text}</p>
        <div className="grid">
          <CustomerView session={session} />
          <section className="panel owner" aria-labelledby="ownerTitle">
            {owner ? (
              <OwnerView
                key={owner.customer.lead.id + ':' + owner.revision}
                owner={owner}
                disabled={blocked}
                error={session.failedSend ? '' : error}
                act={session.act}
                recalculate={session.recalculate}
                refresh={session.refresh}
                onReset={requestReset}
              />
            ) : (
              <>
                <div className="top">
                  <div className="who">
                    <span className="identity">
                      <Icon name="shop" />
                    </span>
                    <h2 id="ownerTitle">בעל העסק</h2>
                  </div>
                </div>
                <p className="feedback" role="status">
                  {busy ? 'מעדכנים את פרטי הפנייה…' : 'הפרטים יופיעו לאחר חיבור מחדש.'}
                </p>
              </>
            )}
          </section>
        </div>
        <p id="privacy" className="notice">
          <Icon name="info" />
          השתמשו בפרטים בדויים בלבד. בהדגמה אין שליחה לעסק או הזמנה בפועל. תקציב ה-AI משותף ומצטבר.
        </p>
        {confirmation && (
          <Dialog alert title="להתחיל מחדש?" onClose={cancelReset}>
            <p>השיחה, הפרטים, ההצעה והטיוטה יימחקו. איפוס ההדגמה אינו מחדש את תקציב ה-AI המשותף.</p>
            <div className="smallTools">
              <button className="tool cancel-reset" data-initial-focus onClick={cancelReset}>
                ביטול והמשך השיחה
              </button>
              <button className="cta confirm-replace" disabled={busy} onClick={() => void reset()}>
                אישור איפוס ההדגמה
              </button>
            </div>
          </Dialog>
        )}
      </main>
    </div>
  );
}
