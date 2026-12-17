import { useState } from 'react';
import type { OwnerAction, OwnerSnapshot } from './api';
import { PriceSummary } from './OwnerPricingCard';
import { MoveSummary } from './MoveSummary';
import { itemLabel } from './leadPresentation';
import { reviewNotes } from './ownerPricingPresentation';

type FinalizationOwner = OwnerSnapshot & {
  pricingEvaluation: NonNullable<OwnerSnapshot['pricingEvaluation']>;
};

/** Local draft only. The parent dispatches the explicit, version-bound owner action. */
export function OwnerFinalizationForm({ owner, mode, pending, onSubmit, onError }: {
  owner: FinalizationOwner;
  mode: 'approve' | 'adjust';
  pending: boolean;
  onSubmit: (action: OwnerAction) => void;
  onError: (message: string) => void;
}) {
  const evaluation = owner.pricingEvaluation;
  const complete = evaluation.completeness === 'COMPLETE_RECOMMENDATION';
  const [amount, setAmount] = useState(!complete || evaluation.suggestedAmount === null ? '' : String(evaluation.suggestedAmount));
  const [reason, setReason] = useState('');
  const [scopeConfirmed, setScopeConfirmed] = useState(false);
  const [reviewedPhotos, setReviewedPhotos] = useState<number[]>([]);
  const photosConfirmed = owner.pendingPhotoItemIndices.every(index => reviewedPhotos.includes(index));
  const validAmount = amount.trim() !== '' && Number.isFinite(Number(amount)) && Number(amount) > 0
    && Number.isSafeInteger(Math.round(Number(amount) * 100)) && Number(amount) === Math.round(Number(amount) * 100) / 100;
  const actionAvailable = mode === 'adjust'
    ? owner.actions.adjust && scopeConfirmed && validAmount
    : owner.actions.approve;

  function submit() {
    if (pending) return;
    if (mode === 'adjust' && !validAmount) {
      onError('יש להזין מחיר סופי חיובי, עם שתי ספרות עשרוניות לכל היותר.');
      return;
    }
    if ((mode === 'adjust' && !scopeConfirmed) || !photosConfirmed) {
      onError('יש לאשר במפורש את היקף ההצעה ואת התנאים שטרם הושלמו.');
      return;
    }
    if (!actionAvailable) return;
    const acknowledgement = {
      leadId: owner.customer.lead.id,
      revision: owner.revision,
      pricingEvaluationId: evaluation.id,
      scopeConfirmed: true,
      omittedCostsAcknowledged: !complete && scopeConfirmed,
      reviewedPhotoItemIndices: reviewedPhotos,
    };
    onSubmit(mode === 'approve'
      ? { ...acknowledgement, action: 'APPROVE' }
      : { ...acknowledgement, action: 'ADJUST_PRICE', amount: Number(amount), internalReason: reason });
  }

  function confirmPhoto(index: number, checked: boolean) {
    setReviewedPhotos(current => checked ? [...current, index] : current.filter(value => value !== index));
  }

  return <form className="owner-form finalization-form" onSubmit={event => {
    event.preventDefault();
    submit();
  }}>
    <PriceSummary owner={owner} />
    <details>
      <summary>לבדיקת פרטי ההובלה והתנאים</summary>
      <MoveSummary move={owner.customer.lead.moveDetails} />
      <ul>{reviewNotes(owner).map(note => <li key={note.key}>{note.label}</li>)}</ul>
    </details>
    {mode === 'adjust' && <>
      <div>
        <label className="priceLabel" htmlFor="approved-amount">מחיר סופי לכל ההובלה (₪)</label>
        <div className="priceInput">
          <input id="approved-amount" dir="ltr" type="number" inputMode="decimal" autoComplete="off"
            min="0.01" step="0.01" required value={amount}
            onChange={event => setAmount(event.target.value)} disabled={pending} />
          <span className="money" aria-hidden="true">₪</span>
        </div>
        {amount && !validAmount && <p className="formError" role="status">יש להזין מחיר חיובי עם עד שתי ספרות אחרי הנקודה.</p>}
      </div>
      <label className="confirm" htmlFor="scope-confirmation">
        <input id="scope-confirmation" type="checkbox" checked={scopeConfirmed} required
          onChange={event => setScopeConfirmed(event.target.checked)} disabled={pending} />
        {complete ? 'בדקתי את הפרטים והתנאים והמחיר הסופי מכסה את כל ההובלה.' :
          'בדקתי את הרכיבים שלא תומחרו והמחיר הסופי כולל גם אותם ואת כל העבודה.'}
      </label>
    </>}
    {owner.pendingPhotoItemIndices.map(index => <label className="confirm" htmlFor={`photo-confirmation-${index}`} key={index}>
      <input id={`photo-confirmation-${index}`} type="checkbox" checked={reviewedPhotos.includes(index)}
        required disabled={pending} onChange={event => confirmPhoto(index, event.target.checked)} />
      בדקתי את הפרטים ואני מאשר להמשיך בלי תמונה של {itemLabel(owner.customer.lead.moveDetails.items, index, true)}. התמונה עדיין חסרה.
    </label>)}
    {mode === 'adjust' && <details>
      <summary>סיבה פנימית לשינוי (רשות)</summary>
      <label htmlFor="internal-reason">סיבה פנימית לשינוי (לא תוצג ללקוח)</label>
      <input id="internal-reason" maxLength={300} value={reason}
        onChange={event => setReason(event.target.value)} disabled={pending} />
    </details>}
    <button className="cta purple stretch" type="submit" disabled={pending || !photosConfirmed || !actionAvailable}>
      אישור ושליחת הצעה
    </button>
    <p className="formNote">ההצעה תופיע רק בשיחת ההדגמה.</p>
  </form>;
}
