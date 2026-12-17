import { useState } from 'react';
import type { OwnerSnapshot, OwnerAction } from './api';
import { AgentState } from './AgentState';
import { presentRequirements, requirementLabels, itemLabel, itemNames, pendingRemovalQuestion, regarding, shortItem } from './leadPresentation';
import { QuoteOverview } from './QuoteOverview';
import { ownerMoney as money, quoteMoney } from './displayFormatting';
import { OwnerPricingCard, PriceSummary } from './OwnerPricingCard';
import { OwnerFinalizationForm } from './OwnerFinalizationForm';
import { AgentIcon, Icon } from './Icon';
import { Dialog } from './Dialog';
import { MoveSummary, localDate } from './MoveSummary';

const decisions = {
  APPROVED: 'המחיר אושר ונשלח',
  ADJUSTED: 'המחיר עודכן ונשלח',
  REQUEST_MORE_INFO: 'נשלחה בקשת מידע',
  HUMAN_HANDOFF: 'האוטומציה נעצרה לטיפול ידני',
};

function ownerUpdate(owner: OwnerSnapshot) {
  const { customer, actions, currentQuote: quote, pricingEvaluation: price } = owner;
  const { lead, nextQuestion } = customer;
  const { requestedDate, items } = lead.moveDetails;
  const photo = owner.pendingPhotoItemIndices[0];
  const removal = pendingRemovalQuestion(customer);
  if (removal) return 'השאלה ללקוח · ' + removal;
  if (lead.conversation?.pendingChange && nextQuestion) return 'ממתינים לתשובת הלקוח לגבי שינוי בהובלה.';
  if (lead.status === 'HUMAN_HANDOFF')
    return owner.coordinationSummary?.status === 'REVIEW_REQUIRED'
      ? 'השינוי דורש בדיקה ידנית לפני תיאום. האישור הקודם נשמר.'
      : 'האוטומציה נעצרה. המשך הטיפול ידני מחוץ להדגמה.';
  if (lead.status === 'LOST') return 'הפנייה נסגרה. אפשר להתחיל הדגמה חדשה.';
  if (quote?.status === 'ACCEPTED') return 'הלקוח אישר את ההצעה. נשאר לתאם איתו מועד וצוות.';
  if (quote?.status === 'SENT') return 'ההצעה שלך נשלחה ללקוח בהדגמה. נמתין לאישור שלו.';
  if (owner.pendingOwnerQuestion) return 'השאלה נשלחה. ממתינים לתשובת הלקוח.';
  const candidate = lead.conversation?.possibleItems[0];
  if (candidate) return 'צריך לברר עם הלקוח אם לכלול גם ' + itemNames[candidate] + ' בהובלה.';
  if (owner.pricingStale && actions.recalculate) return 'הפרטים השתנו. יש לחשב מחדש לפני אישור המחיר.';
  if (actions.approve || actions.adjust) {
    const missing = photo !== undefined && 'חסרה תמונה של ' + itemLabel(items, photo, true);
    const omitted = !!price?.omittedComponents.length && 'יש עלויות להשלמה';
    return 'הפרטים מוכנים לבדיקה. ' + ([missing, omitted].filter(Boolean).join(' ו') || 'אפשר לבדוק ולאשר את המחיר') + '.';
  }
  if (!lead.messages.length) return 'כאן יופיעו פרטי ההובלה אחרי ההודעה הראשונה של הלקוח.';
  const requirement = nextQuestion?.requirements[0];
  if (requirement?.id === 'item.photo' && requestedDate) {
    return (
      <>
        המועד המבוקש הוא <bdi dir="ltr">{localDate(requestedDate)}</bdi>. ביקשתי מהלקוח תמונה.
      </>
    );
  }
  if (requirement?.id.startsWith('dropoff.')) {
    return lead.messages.length === 2
      ? 'קיבלתי פנייה חדשה. אני משלים עם הלקוח את פרטי הפריקה.'
      : 'אני משלים עם הלקוח את פרטי הפריקה.';
  }
  if (requirement?.id === 'requestedDate') return 'פרטי המסלול התקבלו. נשאר לברר את התאריך המבוקש.';
  if (actions.recalculate && !requirement) return 'אפשר לחשב המלצה לפי הפרטים שנאספו.';
  const missing = (requirement && requirementLabels[requirement.id]) || presentRequirements(customer).customerMissing[0];
  return missing ? 'ממתינים לפרט הבא מהלקוח · ' + missing : 'ממתינים להשלמת הפרטים מהלקוח.';
}

function CompactUpdate({ owner }: { owner: OwnerSnapshot }) {
  const { currentQuote: quote, customer, pricingEvaluation: price } = owner;
  const { items, pickup, dropoff } = customer.lead.moveDetails;
  if (customer.lead.conversation?.pendingChange) return <>{pendingRemovalQuestion(customer) ?? ownerUpdate(owner)}</>;
  if (customer.lead.status !== 'HUMAN_HANDOFF' && (quote?.status === 'SENT' || quote?.status === 'ACCEPTED')) {
    const amount = <bdi dir="ltr">₪{quote.approvedAmount.toLocaleString('he-IL')}</bdi>;
    return quote.status === 'SENT' ? <>הצעה בסך {amount} נשלחה ללקוח.</> : <>הלקוח אישר {amount}. יש לתאם מועד וצוות.</>;
  }
  if (owner.actions.adjust && price && !owner.pricingStale) {
    if (price.suggestedAmount === null) return <>נדרש תמחור ידני של ההובלה.</>;
    if (price.completeness === 'PARTIAL_RECOMMENDATION') {
      return <><bdi dir="rtl">{quoteMoney(price.suggestedAmount)}</bdi> בחישוב חלקי · נדרשת השלמת מחיר</>;
    }
    return (
      <>
        המלצה <bdi dir="rtl">{quoteMoney(price.suggestedAmount)}</bdi>.
        {!!owner.pendingPhotoItemIndices.length && ' חסרה תמונה.'}
      </>
    );
  }
  if (
    !owner.pendingOwnerQuestion &&
    customer.lead.status === 'COLLECTING_INFORMATION' &&
    items.length &&
    customer.nextQuestion?.requirements[0]?.id.startsWith('dropoff.')
  ) {
    return (
      <>
        {items
          .slice(0, 3)
          .map((_, index) => shortItem(items, index))
          .join(', ')}
        {items.length > 3 && ' ועוד'}
        {pickup.city && dropoff.city && (
          <>
            {' '}
            · {pickup.city} ← {dropoff.city}
          </>
        )}
      </>
    );
  }
  return <>{ownerUpdate(owner)}</>;
}

type OwnerProps = {
  owner: OwnerSnapshot;
  disabled: boolean;
  error: string;
  act: (action: OwnerAction) => Promise<boolean>;
  recalculate: () => Promise<boolean>;
  refresh: () => Promise<boolean>;
  onReset: () => void;
};

const titles = {
  details: 'פרטי הפנייה לבעל העסק',
  approve: 'אישור מחיר כבעל העסק',
  adjust: 'אישור מחיר כבעל העסק',
  question: 'בקשת מידע נוסף',
  handoff: 'לעצור את האוטומציה בפנייה הזו?',
};

export function OwnerView(props: OwnerProps) {
  const { owner, disabled, error, act, recalculate, refresh, onReset } = props;
  const [form, setForm] = useState<keyof typeof titles | null>(null);
  const [question, setQuestion] = useState('');
  const [localError, setLocalError] = useState('');
  const [refreshNotice, setRefreshNotice] = useState('');
  const { customer, actions, pricingEvaluation: evaluation } = owner;
  const status = customer.lead.status;
  const review = actions.approve || actions.adjust;
  const finalizing = form === 'approve' || form === 'adjust';
  const calculate = !review && actions.recalculate && !customer.nextQuestion;
  const active = !disabled && (review || calculate);
  const sent = status === 'QUOTE_SENT';
  const memory = customer.lead.conversation;
  const done = status === 'WON' && !memory?.pendingChange;
  const requests = [
    memory?.callbackRequested && 'בקשה לחזרה טלפונית',
    memory?.serviceAsked && 'בירור שירות נוסף' + regarding(memory.serviceTopics),
    memory?.cancellationRequested && 'בקשת ביטול לבדיקה',
  ].filter(Boolean).join(' · ');
  const token = { leadId: customer.lead.id, revision: owner.revision };
  const label = {
    HUMAN_HANDOFF: 'טיפול ידני',
    LOST: 'הפנייה נסגרה',
    WON: 'ממתין לתיאום',
    QUOTE_SENT: 'נשלחה הצעה',
    AWAITING_REVIEW: 'בדיקת מחיר',
    READY_FOR_PRICING: 'מוכן לתמחור',
    COLLECTING_INFORMATION: 'איסוף פרטים',
  }[status];
  function open(next: typeof form) {
    setForm(next);
    setLocalError('');
    setRefreshNotice('');
  }
  function close() {
    open(null);
    setQuestion('');
  }
  function startReview() {
    open(actions.approve ? 'approve' : 'adjust');
  }
  async function submit(action: OwnerAction) {
    setLocalError('');
    if (await act(action)) close();
  }
  const update = ownerUpdate(owner);
  return (
    <>
      <div className="top">
        <div className="who">
          <span className="identity">
            <Icon name="shop" />
          </span>
          <h2 id="ownerTitle">בעל העסק</h2>
        </div>
        <span className={'status' + (active ? ' act' : '')} role="status">
          {active ? (review ? 'תורך לאשר' : 'תורך לחשב') : label}
        </span>
      </div>
      <div id="ownerBody" className="scroll" tabIndex={0} aria-label="עדכוני הסוכן לבעל העסק">
        <div className="update">
          <AgentIcon />
          <div className="bubble">
            <span className="name">סוכן ההובלות</span>
            {requests && <strong className="owner-requests">{requests}</strong>}
            <p className="owner-next-action" role="status">
              {update}
            </p>
          </div>
        </div>
        <PriceSummary owner={owner} />
        {(customer.lead.messages.length > 0 || customer.lead.moveDetails.items.length > 0) && (
          <MoveSummary move={customer.lead.moveDetails} />
        )}
      </div>
      <div id="ownerFoot">
        <div className="row">
          <div className="update compactOwner">
            <AgentIcon />
            <div className="latest" role="status">
              {requests ? <strong className="owner-requests">{requests}</strong> : <CompactUpdate owner={owner} />}
            </div>
          </div>
          {!review && !calculate && !done && (
            <div className="hint">
              <Icon name={sent ? 'check' : 'info'} />
              {sent
                ? 'הלקוח יכול לאשר עכשיו את ההצעה'
                : status === 'HUMAN_HANDOFF' || status === 'LOST'
                  ? 'אפשר להתחיל הדגמה חדשה.'
                  : 'רק אחרי אישור שלך יישלח מחיר ללקוח.'}
            </div>
          )}
          <button type="button" className="detail" onClick={() => open('details')} disabled={disabled}>
            פרטים
          </button>
        </div>
        {review ? (
          <button className="cta purple stretch approve-button" disabled={disabled} onClick={startReview}>
            בדיקה ואישור מחיר
          </button>
        ) : calculate ? (
          <button className="cta purple stretch" disabled={disabled} onClick={() => void recalculate()}>
            חשב המלצה מחדש
          </button>
        ) : (
          done && (
            <button className="cta purple stretch" disabled={disabled} onClick={onReset}>
              <Icon name="restart" />
              לנסות שוב
            </button>
          )
        )}
      </div>
      {form && (
        <Dialog title={titles[form]} onClose={close}>
          {(localError || error) && (
            <p className="error-banner" role="alert">
              {localError || error}
            </p>
          )}
          {form === 'details' && (
            <>
              <div className="owner-actions">
                {owner.pendingOwnerQuestion && <p>ממתינים לתשובת הלקוח · {owner.pendingOwnerQuestion}</p>}
                {status === 'HUMAN_HANDOFF' && (
                  <p>
                    האוטומציה נעצרה. המשך הטיפול ידני מחוץ להדגמה. אין כאן ממשק מענה אנושי או אפשרות לחדש את האוטומציה בפנייה
                    זו.
                  </p>
                )}
                {review && (
                  <button className="cta purple stretch" disabled={disabled} onClick={startReview}>
                    בדיקה ואישור מחיר
                  </button>
                )}
                {actions.approve && actions.adjust && (
                  <button className="tool" disabled={disabled} onClick={() => open('adjust')}>
                    שנה מחיר
                  </button>
                )}
                {actions.requestMoreInfo && (
                  <button className="tool" disabled={disabled} onClick={() => open('question')}>
                    בקש מידע נוסף
                  </button>
                )}
                {actions.takeOver && (
                  <button className="tool" disabled={disabled} onClick={() => open('handoff')}>
                    עצור אוטומציה לטיפול ידני
                  </button>
                )}
                <button
                  className="tool"
                  disabled={disabled}
                  onClick={async () => {
                    setRefreshNotice('');
                    if (await refresh()) setRefreshNotice('המידע מעודכן.');
                  }}
                >
                  רענון הפנייה
                </button>
                {refreshNotice && <p role="status">{refreshNotice}</p>}
              </div>
              <QuoteOverview owner={owner} />
              <AgentState state={customer} />
              <OwnerPricingCard owner={owner} pending={disabled} onRecalculate={() => void recalculate()} />
              {owner.reviews.length > 0 && (
                <section className="card owner-history">
                  <h2>היסטוריית החלטות</h2>
                  <ul>
                    {[...owner.reviews].reverse().map(review => (
                      <li key={review.id}>
                        <strong>{decisions[review.decision]}</strong>
                        <time dateTime={review.createdAt}>{new Date(review.createdAt).toLocaleString('he-IL')}</time>
                        <p>
                          המלצה: {review.suggestedAmount === null ? 'לא זמינה' : money(review.suggestedAmount)} · אושר:{' '}
                          {review.approvedAmount === null ? 'טרם אושר' : money(review.approvedAmount)}
                        </p>
                        {review.internalReason && <p>סיבה פנימית: {review.internalReason}</p>}
                        {review.customerQuestion && <p>{review.customerQuestion}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
          {finalizing && evaluation && (
            <OwnerFinalizationForm
              key={form}
              owner={{ ...owner, pricingEvaluation: evaluation }}
              mode={form}
              pending={disabled}
              onSubmit={action => void submit(action)}
              onError={setLocalError}
              onCancel={close}
              onAdjust={actions.adjust ? () => open('adjust') : undefined}
            />
          )}
          {form === 'question' && (
            <form
              className="owner-form"
              onSubmit={event => {
                event.preventDefault();
                if (!disabled && actions.requestMoreInfo && question.trim())
                  void submit({ ...token, action: 'REQUEST_MORE_INFO', question });
              }}
            >
              <label htmlFor="owner-question">השאלה שתישלח ללקוח</label>
              <textarea
                id="owner-question"
                required
                maxLength={500}
                value={question}
                onChange={event => setQuestion(event.target.value)}
                disabled={disabled}
              />
              <button
                type="submit"
                className="cta purple"
                disabled={disabled || !question.trim() || !actions.requestMoreInfo}
              >
                שלח שאלה ללקוח
              </button>
            </form>
          )}
          {form === 'handoff' && (
            <div className="handoff-confirmation">
              <p>לא ניתן לחדש את האוטומציה בפנייה זו. ההמשך יהיה בטיפול ידני מחוץ להדגמה. אין כאן צ׳אט עם נציג.</p>
              <button
                className="cta purple stretch"
                disabled={disabled || !actions.takeOver}
                onClick={() => void submit({ ...token, action: 'TAKE_OVER_CONVERSATION' })}
              >
                אשר עצירה והמשך ידני
              </button>
            </div>
          )}
          {!finalizing && form !== 'details' && (
            <button
              className="tool cancel-action"
              data-initial-focus={form === 'handoff' || undefined}
              disabled={disabled}
              onClick={close}
            >
              ביטול
            </button>
          )}
        </Dialog>
      )}
    </>
  );
}
