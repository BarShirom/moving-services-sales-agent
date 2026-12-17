import { pendingRemovalQuestion } from '../../server/src/demo/messageRecovery';
import type { DemoSnapshot } from './api';
import type { MoveItem } from '../../server/src/domain/lead';
import { pricingRules } from '../../server/src/domain/pricing/pricingRules';
import { formatCharacteristics } from '../../server/src/domain/formatCharacteristics';
import { definiteItem, feminine, names, plural, singular } from '../../server/src/domain/itemDisplay';
import { sizeLabels } from './displayFormatting';

type LeadStatus = DemoSnapshot['lead']['status'];

// Every lifecycle status needs an explicit stage and customer-facing footnote.
const lifecyclePresentation: Record<LeadStatus, { stage: number | null; footnote: string }> = {
  COLLECTING_INFORMATION: { stage: 0, footnote: 'כל הצעת מחיר מחייבת אישור של בעל העסק.' },
  READY_FOR_PRICING: { stage: 1, footnote: 'כל הצעת מחיר מחייבת אישור של בעל העסק.' },
  AWAITING_REVIEW: { stage: 1, footnote: 'כל הצעת מחיר מחייבת אישור של בעל העסק.' },
  QUOTE_SENT: { stage: 2, footnote: 'המועד המבוקש עדיין לא שוריין.' },
  WON: { stage: 3, footnote: 'אישור המחיר אינו שריון מועד ההובלה.' },
  LOST: { stage: null, footnote: 'כל הצעת מחיר מחייבת אישור של בעל העסק.' },
  HUMAN_HANDOFF: { stage: null, footnote: 'כל הצעת מחיר מחייבת אישור של בעל העסק.' },
};

export function currentStage(state: DemoSnapshot | null): number | null {
  return state ? lifecyclePresentation[state.lead.status].stage : null;
}

export function nextStepFootnote(state: DemoSnapshot | null): string {
  return state ? lifecyclePresentation[state.lead.status].footnote : 'כל הצעת מחיר מחייבת אישור של בעל העסק.';
}

export function statusLabel(state: DemoSnapshot): string {
  const labels: Record<DemoSnapshot['lead']['status'], string> = {
    COLLECTING_INFORMATION: state.nextQuestion ? 'איסוף מידע' : 'ממתין למידע נוסף',
    READY_FOR_PRICING: 'מוכן לבדיקה ותמחור',
    AWAITING_REVIEW: 'ממתין לבדיקה',
    QUOTE_SENT: 'הצעת המחיר נשלחה',
    WON: 'הלקוח אישר את המחיר',
    LOST: 'הפנייה נסגרה',
    HUMAN_HANDOFF: 'האוטומציה נעצרה',
  };
  return labels[state.lead.status];
}

export const itemNames: Record<string, string> = { ...singular, box: plural.box };
function knownType(type: string | null): type is keyof typeof singular {
  return !!type && Object.hasOwn(singular, type);
}
export const requirementLabels: Record<string, string> = {
  items: 'פריטים להובלה', 'pickup.city': 'עיר האיסוף', 'pickup.address': 'כתובת האיסוף',
  'item.inclusion': 'אישור רשימת הפריטים',
  'pickup.houseNumber': 'מספר הבית באיסוף', 'dropoff.houseNumber': 'מספר הבית בפריקה',
  'pickup.floor': 'קומת האיסוף', 'pickup.elevator': 'מעלית באיסוף',
  'dropoff.city': 'עיר הפריקה', 'dropoff.address': 'כתובת הפריקה',
  'dropoff.floor': 'קומת הפריקה', 'dropoff.elevator': 'מעלית בפריקה',
  requestedDate: 'תאריך ההובלה', specialAccessNotes: 'פרטי גישה מיוחדים',
  'item.type': 'סוג הפריט', 'item.support': 'בדיקת תמחור', 'item.quantity': 'כמות',
  'item.size': 'גודל הפריט', 'item.width': 'רוחב', 'item.height': 'גובה', 'item.depth': 'עומק',
  'item.disassembly': 'צורך בפירוק', 'item.assembly': 'צורך בהרכבה', 'item.photo': 'תמונה',
};

export function itemLabel(items: MoveItem[], index: number, definite = false): string {
  const item = items[index];
  const fallback = `פריט ${index + 1}`;
  if (!item || !knownType(item.type)) return fallback;
  const label = definite ? names[item.type] : itemNames[item.type];
  const peers = items.filter(other => other.type === item.type);
  if (peers.length === 1) return label;
  // Quote rows already show their own description. A stand-alone photo or
  // service reference needs an explicit descriptor to identify its subject.
  const target = definite ? definiteItem(item, label) : label;
  if (definite && !peers.some(other => other !== item && definiteItem(other, label) === target)) return target;
  return target + ' (' + fallback + ')';
}

export function describedItem(label: string, description?: string | null): string {
  if (!description) return label;
  const name = label === 'מיטה' && /^(?:יחיד|ילדים|קומתיים|תינוק|נוער)(?: |$)/u.test(description) ? 'מיטת' : label;
  return name + ' ' + description;
}

function summaryName(item: MoveItem, index: number): string {
  const { type, quantity, sizeCategory, characteristics } = item;
  const fallback = `פריט ${index + 1}`;
  const known = knownType(type);
  const description = item.description || (characteristics && formatCharacteristics(characteristics));
  const size = sizeCategory && !(sizeCategory === 'FOUR_DOOR' && characteristics?.doorCount === 4)
    && sizeLabels[sizeCategory];
  if (quantity && quantity > 1) return [quantity + ' ' + (known ? plural[type] : fallback), description, size].filter(Boolean).join(' · ');
  const name = type === 'box' && quantity === 1 ? 'ארגז אחד' : known ? itemNames[type] : fallback;
  const adjective = size && known && feminine(type) && sizeCategory !== 'FOUR_DOOR' ? size + 'ה' : size;
  return [describedItem(name, description), adjective].filter(Boolean).join(' ');
}

export function shortItem(items: MoveItem[], index: number): string {
  const item = items[index];
  if (!item) return itemLabel(items, index);
  const label = summaryName(item, index);
  return items.some((other, i) => i !== index && other.type === item.type && summaryName(other, i) === label)
    ? `${label} (פריט ${index + 1})` : label;
}

function reviewItem(items: MoveItem[], index: number) {
  const item = items[index];
  return item && (item.description || item.type === 'box' || (item.quantity ?? 1) > 1 || items.some(other => other !== item && other.type === item.type))
    ? shortItem(items, index) : itemLabel(items, index);
}

export function itemPricingReviewLabel(items: MoveItem[], index: number): string {
  const { type, quantity } = items[index] ?? {};
  const female = knownType(type) && feminine(type);
  const many = (quantity ?? 1) > 1 || (type === 'box' && !quantity);
  const verb = many ? (female ? 'דורשות' : 'דורשים') : (female ? 'דורשת' : 'דורש');
  return `${reviewItem(items, index)}: ${verb} בדיקת תמחור`;
}

export function highBoxVolumeLabel(items: MoveItem[]): string | undefined {
  const boxes = items.filter(item => item.type === 'box');
  if (boxes.some(item => item.quantity === null)) return undefined;
  const quantity = boxes.reduce((sum, item) => sum + item.quantity!, 0);
  // Reuse the existing review threshold; this is only a label, never a price calculation.
  return quantity > pricingRules.review.maxBoxes ? `נפח גבוה: ${quantity} ארגזים, נדרשת בדיקה` : undefined;
}

/** Display grouping only. Backend requirements, readiness and pricing remain unchanged. */
export function presentRequirements(state: DemoSnapshot): { customerMissing: string[]; ownerReview: string[] } {
  const items = state.lead.moveDetails.items;
  const customerMissing: string[] = [];
  const ownerReview: string[] = [];
  const memory = state.lead.conversation;
  for (const type of memory?.possibleItems ?? []) {
    const description = memory?.possibleCharacteristics?.[type];
    const name = describedItem(itemNames[type], description && formatCharacteristics(description));
    ownerReview.push(`${name}: יש לברר אם לכלול בהובלה לפני הצעת מחיר`);
  }
  if (state.lead.conversation?.removalAsked) ownerReview.push('נשאלה שאלה על פינוי פריט ישן. השירות טרם אושר.');
  if (memory?.callbackRequested) ownerReview.push('בקשה לחזרה טלפונית' + regarding(memory.callbackTopics) + '. לא נוצר קשר מחוץ להדגמה.');
  if (memory?.serviceAsked) ownerReview.push('שאלה על שירות נוסף' + regarding(memory.serviceTopics) + '. יש לבדוק את הפרטים בשיחה לפני אישור.');
  if (memory?.deferred.length) {
    const later = memory.deferred.map(({ id, itemIndex }) =>
      requirementLabels[id] + (itemIndex === undefined ? '' : ' (' + reviewItem(items, itemIndex) + ')'));
    ownerReview.push('להשלמה בהמשך · ' + [...new Set(later)].join(', '));
  }
  if (memory?.cancellationRequested) ownerReview.push('בקשת ביטול ממתינה לבדיקה ידנית.');
  const dimensions = new Set<number>();
  const dimensionIds = ['item.size', 'item.width', 'item.height', 'item.depth'];
  const missing = [...state.requirements.missingRequired, ...state.requirements.pendingReview];
  for (const requirement of missing) {
    const index = requirement.itemIndex;
    if (requirement.id === 'item.inclusion' && pendingRemovalQuestion(state)) {
      customerMissing.push(memory?.pendingChange?.kind === 'clarify' ? 'בחירת הפריטים להסרה' : 'אישור ההסרה מהרשימה');
    } else if (requirement.id === 'item.support') {
      ownerReview.push(index === undefined ? 'פריט: דורש בדיקת תמחור' : itemPricingReviewLabel(items, index));
    } else if (index !== undefined && dimensionIds.includes(requirement.id)) {
      if (dimensions.has(index)) continue;
      dimensions.add(index);
      const group = missing.filter(entry => entry.itemIndex === index && dimensionIds.includes(entry.id));
      const unavailable = group.some(entry => entry.availability === 'TEMPORARILY_UNAVAILABLE');
      const label = unavailable || group.some(entry => entry.id !== 'item.size') ? 'מידות' : 'גודל';
      customerMissing.push(`${label} ${itemLabel(items, index, true)}${unavailable ? ': לא זמינות כרגע' : ''}`);
    } else if (requirement.id === 'item.photo' && index !== undefined && items[index]?.photoStatus === 'NOT_AVAILABLE') {
      ownerReview.push(`${reviewItem(items, index)}: בדיקה ללא תמונה`);
    } else {
      customerMissing.push(`${requirementLabels[requirement.id] ?? 'פרט להשלמה'}${index === undefined ? '' : ` (${reviewItem(items, index)})`}`);
    }
  }
  const volume = highBoxVolumeLabel(items);
  if (volume) ownerReview.push(volume);
  if (state.unappliedItems.length) ownerReview.push('פריטים דומים: נדרשת הבהרה לאיזה פריט שייך העדכון');
  return { customerMissing, ownerReview };
}

export function regarding(topics?: readonly string[]) {
  return topics?.length ? ' · ' + topics.join(', ') : '';
}

export { pendingRemovalQuestion };

export function nextStepLabel(state: DemoSnapshot | null): string {
  if (!state) return 'המשך השיחה יופיע לאחר החיבור לשרת.';
  const question = pendingRemovalQuestion(state);
  if (question) return 'ממתינים לתשובת הלקוח · ' + question;
  const status = state.lead.status;
  switch (status) {
    case 'HUMAN_HANDOFF': return 'המשך טיפול ידני מחוץ להדגמה.';
    case 'QUOTE_SENT': return 'ממתינים לתשובת הלקוח להצעה.';
    case 'WON': return 'ממתין לתיאום';
    case 'LOST': return 'הפנייה נסגרה.';
    case 'COLLECTING_INFORMATION':
    case 'AWAITING_REVIEW':
    case 'READY_FOR_PRICING':
      return collectionNextStep(state);
    default: {
      const unhandled: never = status;
      throw new Error(`Unhandled lifecycle status: ${unhandled}`);
    }
  }
}

function collectionNextStep(state: DemoSnapshot): string {
  if (state.nextQuestion) return 'המשך איסוף הפרטים מהלקוח.';
  const missing = state.requirements.missingRequired;
  const manualReview = missing.length > 0 && missing.every(requirement =>
    requirement.id === 'item.support' || requirement.availability === 'TEMPORARILY_UNAVAILABLE');
  if (state.lead.status === 'AWAITING_REVIEW' || state.lead.status === 'READY_FOR_PRICING' || manualReview) {
    return 'המשך לבדיקת בעל העסק ולתמחור.';
  }
  return 'ממתינים לעדכון על הפרטים החסרים.';
}
