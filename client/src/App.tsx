import { useLayoutEffect, useRef, useState } from 'react';
import { AgentBubble, ConversationMessages, Transcript } from './ConversationMessages';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import { OwnerView } from './OwnerView';
import { CustomerQuoteOverview } from './QuoteOverview';
import { useDemoSession } from './useDemoSession';
import { statusLabel } from './leadPresentation';

const example = 'צריך להעביר מקרר גדול, שידה קטנה וכ-15 ארגזים מרמת גן לתל אביב. האיסוף ברחוב הדגמה 11, קומה 2 בלי מעלית.';
type Session = ReturnType<typeof useDemoSession>;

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
  const closed = ['AI_BUDGET_EXHAUSTED', 'AI_WINDOW_CLOSED'].includes(errorCode);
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
          {closed && <strong>עיבוד ה-AI סגור</strong>}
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
  const offering = status === 'QUOTE_SENT';
  const done = status === 'WON';
  const review = owner?.actions.adjust || owner?.actions.approve || (owner?.actions.recalculate && !state?.nextQuestion);
  const compact = !!(review || offering || done);
  const showComposer = !compact || editing || !!text;
  const photoRequested = state?.nextQuestion?.requirements.some(requirement => requirement.id === 'item.photo');
  const active = !needsRefresh && (offering || (!review && status === 'COLLECTING_INFORMATION'));
  const label = customerStatus(session, !!review);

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
        {state && !needsRefresh && (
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
              aria-describedby="privacy"
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <button type="submit" className="cta send-button" disabled={blocked || messageCooldown || !text.trim() || !state}>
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
  const { owner, state, error, blocked, pending, confirmation, busy, requestReset, reset, cancelReset } = session;
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Mobile browsers may resize only the visual viewport for the keyboard.
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      if (!frame.current || viewport.scale !== 1) return;
      frame.current.style.setProperty('--room', viewport.height + 'px');
      frame.current.classList.toggle('keyboard', viewport.height < window.innerHeight - 120);
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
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
            <span className="pill">הדגמה</span>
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
        <p className="intro">
          <span className="long">נסו את שני הצדדים. </span>שלחו פרטים <b>כלקוח</b> ואשרו את המחיר <b>כבעל העסק</b>.
        </p>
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
          פרטים סינתטיים בלבד. <span>אין שליחה לעסק או הזמנה בפועל.</span> תקציב ה-AI משותף ומצטבר.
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
