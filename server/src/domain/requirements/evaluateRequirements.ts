import { definiteItem } from '../itemDisplay.js';
import type { Lead } from '../lead.js';
import type { RequirementContext, RequirementEvaluation, RequirementResult } from './types.js';
import { selectNextQuestion } from './nextQuestion.js';
import { getItemRequirementProfile } from './itemRequirementProfiles.js';

const hasText = (value: string | null): boolean => value !== null && value.trim().length > 0;
const positive = (value: number | null): boolean => value !== null && Number.isFinite(value) && value > 0;

// A numeric-only address can preserve the customer's house number, but never
// closes the street requirement on its own.
export function numberWithoutStreet(address: string | null): boolean {
  return /^[1-9]\d{0,4}[א-ת]?$/u.test(address?.trim() ?? '');
}

export function evaluateRequirements(lead: Lead, context: RequirementContext = {}): RequirementEvaluation {
  const requirements: RequirementResult[] = [];
  function add(
    id: RequirementResult['id'], known: boolean, question: string | null,
    options: { applicable?: boolean; conditional?: boolean; stage?: RequirementResult['stage']; itemIndex?: number; temporarilyUnavailable?: boolean } = {},
  ): void {
    const status = options.applicable === false ? 'NOT_APPLICABLE' : known ? 'SATISFIED' : 'MISSING';
    requirements.push({
      id, ...(options.itemIndex === undefined ? {} : { itemIndex: options.itemIndex }),
      stage: options.stage ?? 'PRICING', status,
      conditional: options.conditional ?? false,
      ...(status === 'MISSING' && options.temporarilyUnavailable ? { availability: 'TEMPORARILY_UNAVAILABLE' as const } : {}),
      question: status === 'MISSING' && !options.temporarilyUnavailable ? question : null,
    });
  }

  const move = lead.moveDetails;
  add('items', move.items.length > 0, 'מה צריך להעביר?');
  // A possible item has no inventory index or price yet. The dialogue policy
  // asks about one candidate at a time, after collecting the known items.
  if (lead.conversation?.pendingChange || lead.conversation?.possibleItems.length) add('item.inclusion', false, null, { conditional: true });

  // Location groups come first so a known item and cities lead to address questions.
  for (const side of ['pickup', 'dropoff'] as const) {
    const location = move[side];
    const label = side === 'pickup' ? 'האיסוף' : 'הפריקה';
    add(`${side}.city`, hasText(location.city), `באיזו עיר ${label}?`);
    const partial = lead.conversation?.pendingHouseNumbers?.includes(side);
    const needsStreet = numberWithoutStreet(location.address);
    add(`${side}.address`, hasText(location.address) && !needsStreet, partial || needsStreet ? `באיזה רחוב ${label}?`
      : `מה הכתובת המדויקת של ${label}${hasText(location.city) ? ` בעיר ${location.city}` : ''}?`);
    if (partial) add(`${side}.houseNumber`, false, `מה מספר הבית ב${label.slice(1)}?`, { conditional: true });
    add(`${side}.floor`, location.floor !== null && Number.isInteger(location.floor), `באיזו קומה ${label}?`);
    add(`${side}.elevator`, location.elevator !== null, `האם יש מעלית בכתובת ${label}?`);
  }
  add('requestedDate', hasText(move.requestedDate), 'באיזה תאריך תרצו לבצע את ההובלה?');

  move.items.forEach((item, itemIndex) => {
    const profile = getItemRequirementProfile(item.type);
    const hints = context.items?.[itemIndex] ?? {};
    const repeated = move.items.filter(other => other.type === item.type).length > 1;
    const base = profile?.label ?? 'הפריט';
    const variant = definiteItem(item, base);
    const unique = repeated && move.items.filter(row => row.type === item.type && definiteItem(row, base) === variant).length === 1;
    const label = unique ? variant : repeated ? `${base} (פריט ${itemIndex + 1})` : base;
    const options = { itemIndex, conditional: true };
    const typed = hasText(item.type);
    add('item.type', typed, `מה סוג ${label}?`, { itemIndex });
    // Unsupported types need a human-defined policy, not another customer type question.
    add('item.support', profile?.transportReview === 'STANDARD', null, { ...options, applicable: typed });
    add('item.quantity', positive(item.quantity) && Number.isInteger(item.quantity),
      `מה הכמות של ${label}?`, { ...options, applicable: profile?.quantityRequired === true || hints.quantityRequired === true });

    const completeDimensions = Object.values(item.dimensions).every(positive);
    const partialDimensions = Object.values(item.dimensions).some(value => value !== null);
    const sizeKnown = hasText(item.sizeCategory) || completeDimensions;
    const dimensionOptions = { ...options, temporarilyUnavailable: item.dimensionsAvailable === false };
    const dimensionsNeeded = hints.dimensionsRequired === true || (profile?.sizeRelevant === true && !sizeKnown && (partialDimensions || item.dimensionsAvailable === true));
    // Accept offered measurements without turning optional review information into
    // a new pricing policy. Availability alone never satisfies a measurement.
    const dimensionsOffered = item.dimensionsAvailable !== null
      || (item.photoStatus === 'NOT_AVAILABLE' && partialDimensions && item.dimensionsAvailable !== false);
    const sizeQuestion = item.type === 'refrigerator' && !repeated && (item.quantity ?? 1) === 1
      ? 'איזה מקרר יש לך, קטן, רגיל, גדול או ארבע דלתות?'
      : item.characteristics ? `מה המידות של ${label} בסנטימטרים?` : `מה הגודל או סוג הדגם של ${label}?`;
    add('item.size', sizeKnown, dimensionsNeeded ? null : sizeQuestion,
      { ...dimensionOptions, applicable: profile?.sizeRelevant === true });
    for (const [axis, title] of [['width', 'הרוחב'], ['height', 'הגובה'], ['depth', 'העומק']] as const) {
      add(`item.${axis}`, positive(item.dimensions[axis]), `מה ${title} של ${label} בסנטימטרים?`,
        { ...dimensionOptions, applicable: dimensionsNeeded || dimensionsOffered, stage: dimensionsNeeded ? 'PRICING' : 'REVIEW' });
    }
    add('item.disassembly', item.requiresDisassembly !== null, `האם נדרש פירוק של ${label}?`,
      { ...options, applicable: hints.disassemblyRelevant ?? profile?.serviceQuestionsRelevant ?? false });
    add('item.assembly', item.requiresAssembly !== null, `האם נדרשת הרכבה של ${label} ביעד?`,
      { ...options, applicable: hints.assemblyRelevant ?? profile?.serviceQuestionsRelevant ?? false });
    // Unavailable photos still need human review, but must not be requested again automatically.
    const photoQuestion = `יש לך תמונה של ${label} לבדיקה?` + (completeDimensions ? '' : ' אם אין, אפשר גם למסור מידות.');
    add('item.photo', item.photoStatus === 'RECEIVED', item.photoStatus === 'NOT_AVAILABLE' ? null : photoQuestion,
      { ...options, stage: 'REVIEW', applicable: item.photoStatus !== 'NOT_APPLICABLE' });
  });
  add('specialAccessNotes', hasText(move.specialAccessNotes), 'מה חשוב לדעת על קשיי הגישה במקום?',
    { conditional: true, applicable: context.specialAccessDetailsRequired === true });

  const missingRequired = requirements.filter(result => result.stage === 'PRICING' && result.status === 'MISSING');
  const pendingReview = requirements.filter(result => result.stage === 'REVIEW' && result.status === 'MISSING');
  return {
    requirements, missingRequired, pendingReview,
    readyForPricing: missingRequired.length === 0,
    nextQuestion: selectNextQuestion(requirements),
  };
}

// Only collection readiness is managed here; review, sent, and closed states stay intact.
export function updateLeadReadiness(lead: Lead, context: RequirementContext = {}): Lead {
  if (lead.status !== 'COLLECTING_INFORMATION' && lead.status !== 'READY_FOR_PRICING') return lead;
  const status = evaluateRequirements(lead, context).readyForPricing ? 'READY_FOR_PRICING' : 'COLLECTING_INFORMATION';
  if (status === lead.status) return lead;
  return { ...lead, status, updatedAt: new Date().toISOString() };
}
