import { useState } from 'react';
import { Dialog } from './Dialog';
import { Icon } from './Icon';
import type { DemoSnapshot, OwnerSnapshot } from './api';
import { describedItem, itemLabel } from './leadPresentation';

import { quoteMoney as money, booleanLabel as yesNo, sizeLabels as sizes } from './displayFormatting';

/** Customer-safe projection only; the server still validates scope, status and version. */
export function CustomerQuoteOverview({ state, disabled, accepting, onAccept }: {
  state: DemoSnapshot; disabled: boolean; accepting: boolean; onAccept: () => void;
}) {
  const [details, setDetails] = useState(false);
  const quote = state.quote;
  if (!quote || quote.leadId !== state.lead.id || !['SENT', 'ACCEPTED'].includes(quote.status)) return null;
  const canAccept = quote.status === 'SENT' && state.lead.status === 'QUOTE_SENT';
  const accepted = quote.status === 'ACCEPTED' && state.lead.status === 'WON';
  if (!accepted && !canAccept) return null;
  return <div className="customer-quote-summary" aria-busy={accepting}>
    {canAccept ? <button type="button" className="cta stretch accept-quote-button" disabled={disabled} onClick={onAccept}>
      <Icon name="check" />{accepting ? 'שומרים את אישור ההצעה…' : <>אישור ההצעה בסך <bdi dir="ltr" className="final-quote-amount">₪{quote.approvedAmount.toLocaleString('he-IL')}</bdi></>}
    </button> : <div className="end" role="status"><Icon name="end" />ההצעה אושרה · ממתינים לתיאום ידני</div>}
    <button type="button" className="link" onClick={() => setDetails(true)}>פרטי ההצעה</button>
    {details && <Dialog title="פרטי ההצעה" onClose={() => setDetails(false)}>
      <CustomerScope quote={quote} accepted={accepted} />
    </Dialog>}
  </div>;
}

export function CustomerScope({ quote, accepted }: { quote: NonNullable<DemoSnapshot['quote']>; accepted: boolean }) {
  return <>
    <strong className="bigprice"><bdi dir="ltr">₪{quote.approvedAmount.toLocaleString('he-IL')}</bdi></strong>
      <p className="quote-scope">{quote.scope.items.map((item, index) => `${describedItem(itemLabel(quote.scope.items, index), item.description)} (כמות: ${item.quantity ?? 'טרם צוינה'})`).join(' · ') || 'פרטי התכולה טרם צוינו'}<br />
      איסוף: {[quote.scope.pickup.address, quote.scope.pickup.city].filter(Boolean).join(', ') || 'טרם צוין'} (קומה: {quote.scope.pickup.floor ?? 'טרם צוינה'}, מעלית: {yesNo(quote.scope.pickup.elevator)}); פריקה: {[quote.scope.dropoff.address, quote.scope.dropoff.city].filter(Boolean).join(', ') || 'טרם צוינה'} (קומה: {quote.scope.dropoff.floor ?? 'טרם צוינה'}, מעלית: {yesNo(quote.scope.dropoff.elevator)}).
      {' '}מועד מבוקש: <bdi dir="ltr">{[quote.scope.requestedDate, quote.scope.requestedTime].filter(Boolean).join(' · ') || 'טרם צוין'}</bdi>.
    </p>
    <p className="quote-coordination">{accepted ? 'אישור המחיר נשמר. נדרש תיאום ידני מחוץ להדגמה.' : 'האישור מתייחס להובלה המתוארת בהצעה זו.'} לא שוריינו מועד או צוות.</p>
  </>;
}

export function QuoteOverview({ owner }: { owner: OwnerSnapshot }) {
  const quote = owner.currentQuote;
  const summary = owner.coordinationSummary;
  if ((!quote || !['SENT', 'ACCEPTED'].includes(quote.status)) && !summary) return null;
  return <>
    {quote && ['SENT', 'ACCEPTED'].includes(quote.status) && <section className="card final-quote-card" aria-labelledby="final-quote-heading">
      <div className="card-heading"><h2 id="final-quote-heading">{quote.status === 'ACCEPTED' ? 'הלקוח אישר את המחיר' : 'הצעת המחיר נשלחה'}</h2></div>
      <p>מחיר סופי שאושר להובלה המתוארת: <strong className="final-quote-amount">{money(quote.approvedAmount)}</strong></p>
      <p>{owner.customer.lead.status === 'HUMAN_HANDOFF' ? 'המשך הטיפול ידני, מחוץ להדגמה.' : quote.status === 'ACCEPTED' ? 'ממתין לתיאום' : 'ממתינים לתשובת הלקוח'}</p>
      <p className="muted">הצעה {quote.version} · המועד המבוקש אינו מועד משוריין.</p>
      {quote.omittedCostsAcknowledged && <p>בעל העסק אישר שהמחיר הסופי מכסה גם את הרכיבים שלא תומחרו במנוע.</p>}
      {!!quote.reviewedPhotoItemIndices.length && <ul className="photo-decisions">{quote.reviewedPhotoItemIndices.map(index => <li key={index}>
        {itemLabel(quote.scope.items, index)}: בעל העסק אישר להמשיך ללא תמונה. התמונה לא התקבלה.
      </li>)}</ul>}
    </section>}
    {summary && <section className="card coordination-summary" aria-labelledby="coordination-heading">
      <div className="card-heading"><h2 id="coordination-heading">סיכום לתיאום ידני</h2><span className="status-label">{summary.status === 'REVIEW_REQUIRED' ? 'נדרשת בדיקה לפני תיאום' : 'ממתין לתיאום'}</span></div>
      <p>מחיר שהלקוח אישר: <strong>{money(summary.acceptedAmount)}</strong></p>
      <p className="muted">טרם שוריינו מועד או צוות להובלה.</p>
      <h3>הפריטים שאושרו בהצעה</h3>
      <ul>{summary.scope.items.map((item, index) => <li key={index}>{itemLabel(summary.scope.items, index)} · כמות: {item.quantity ?? 'טרם צוינה'}
        {item.sizeCategory ? ` · גודל: ${sizes[item.sizeCategory] ?? item.sizeCategory}` : ''}
        {item.description && ' · ' + item.description}
      </li>)}</ul>
      <h3>מסלול וגישה</h3>
      <ul>{(['pickup', 'dropoff'] as const).map(side => <li key={side}>
        {side === 'pickup' ? 'איסוף' : 'פריקה'}: {[summary.scope[side].address, summary.scope[side].city].filter(Boolean).join(', ') || 'כתובת טרם נמסרה'}
        {` · קומה: ${summary.scope[side].floor ?? 'טרם צוינה'} · מעלית: ${yesNo(summary.scope[side].elevator)}`}
      </li>)}</ul>
      <p>מועד מבוקש: <bdi dir="ltr">{[summary.scope.requestedDate, summary.scope.requestedTime].filter(Boolean).join(' · ') || 'טרם נמסר'}</bdi>. נדרש תיאום סופי.</p>
      {summary.scope.specialAccessNotes && <p>פרטי גישה: {summary.scope.specialAccessNotes}</p>}
      <h3>שירותים שנכללו במפורש</h3>
      {summary.scope.items.some(item => item.requiresDisassembly || item.requiresAssembly) ? <ul>{summary.scope.items.flatMap((item, index) => [
        item.requiresDisassembly === true && <li key={`${index}-disassembly`}>פירוק {itemLabel(summary.scope.items, index, true)}</li>,
        item.requiresAssembly === true && <li key={`${index}-assembly`}>הרכבת {itemLabel(summary.scope.items, index, true)}</li>,
      ])}</ul> : <p>לא נמסרו שירותי פירוק או הרכבה שנדרשים במפורש.</p>}
      {!!summary.unresolvedDetails.length && <><h3>פרטים שעדיין דורשים בירור</h3><ul>{summary.unresolvedDetails.map((detail, index) => <li key={index}>{detail}</li>)}</ul></>}
      <h3>אישורי בעל העסק</h3>
      <ul><li>{summary.omittedCostsAcknowledged ? 'אושר שהמחיר הסופי מכסה את הרכיבים שלא תומחרו במנוע.' : 'אושרה הצעת המחיר על בסיס החישוב המלא.'}</li>
        {summary.reviewedPhotoItemIndices.map(index => <li key={index}>{itemLabel(summary.scope.items, index)}: אושר להמשיך ללא תמונה; התמונה עדיין חסרה.</li>)}
      </ul>
    </section>}
  </>;
}
