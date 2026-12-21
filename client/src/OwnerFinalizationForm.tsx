import { useLayoutEffect, useRef, useState } from 'react';
import type { OwnerAction, OwnerSnapshot } from './api';
import { PriceSummary } from './OwnerPricingCard';
import { MoveSummary } from './MoveSummary';
import { itemLabel } from './leadPresentation';
import { reviewNotes } from './ownerPricingPresentation';

type FinalizationOwner = OwnerSnapshot & {
  pricingEvaluation: NonNullable<OwnerSnapshot['pricingEvaluation']>;
};

/** Local draft only. The parent dispatches the explicit, version-bound owner action. */
export function OwnerFinalizationForm({ owner, mode, pending, onSubmit, onError, onCancel, onAdjust }: {
  owner: FinalizationOwner;
  mode: 'approve' | 'adjust';
  pending: boolean;
  onSubmit: (action: OwnerAction) => void;
  onError: (message: string) => void;
  onCancel: () => void;
  onAdjust?: () => void;
}) {
  const evaluation = owner.pricingEvaluation;
  const complete = evaluation.completeness === 'COMPLETE_RECOMMENDATION';
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [scopeConfirmed, setScopeConfirmed] = useState(false);
  const [reviewedPhotos, setReviewedPhotos] = useState<number[]>([]);
  const photosConfirmed = owner.pendingPhotoItemIndices.every(index => reviewedPhotos.includes(index));
  const validAmount = amount.trim() !== '' && Number.isFinite(Number(amount)) && Number(amount) > 0
    && Number.isSafeInteger(Math.round(Number(amount) * 100)) && Number(amount) === Math.round(Number(amount) * 100) / 100;
  const actionAvailable = mode === 'adjust'
    ? owner.actions.adjust && scopeConfirmed && validAmount
    : owner.actions.approve;

  // A software keyboard can move scrolling from the fields to the entire form.
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const node = form.current;
    if (!node || !window.ResizeObserver) return;
    const resize = new ResizeObserver(() => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && node.contains(focused) && focused.matches('input, button, summary')) {
        focused.scrollIntoView({ block: focused.matches('input') ? 'center' : 'nearest', inline: 'nearest' });
      }
    });
    resize.observe(node);
    return () => resize.disconnect();
  }, []);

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

  return <form ref={form} className="owner-form finalization-form" onSubmit={event => {
    event.preventDefault();
    submit();
  }}>
    <div className="review-fields" tabIndex={0} role="region" aria-label="פרטים ותנאים לאישור">
      <PriceSummary owner={owner} />
      {mode === 'approve' && onAdjust && <button type="button" className="tool" disabled={pending} onClick={onAdjust}>
        שנה מחיר
      </button>}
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
    </div>
    <div className="review-actions">
      <button className="cta purple" type="submit" disabled={pending || !photosConfirmed || !actionAvailable}>
        אישור ושליחת הצעה
      </button>
      <button type="button" className="tool cancel-action" disabled={pending} onClick={onCancel}>ביטול</button>
      <p className="formNote">ההצעה תופיע רק בשיחת ההדגמה.</p>
    </div>
  </form>;
}
