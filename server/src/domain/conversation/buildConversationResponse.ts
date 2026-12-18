import { acknowledgeEvent, type ConversationEvent } from './conversationEvents.js';
import { plural } from '../itemDisplay.js';
import { itemLabel, names } from './inventory.js';
import type { Lead } from '../lead.js';
import type { RequirementEvaluation } from '../requirements/types.js';

export const handoffText = 'האוטומציה בהדגמה נעצרה. המשך הטיפול נעשה ידנית מחוץ להדגמה. פרטים והודעות נוספות נשמרים רק בשיחת ההדגמה הזמנית, ואינם נשלחים לנציג.';

export interface ConversationResponse {
  acknowledgement?: string;
  responseText: string;
}

// Compare the resolved inventory and verified corrections. A proposal alone
// cannot establish that an addition or change actually happened.
export function appliedChanges(previous: Lead | undefined, lead: Lead, events: ConversationEvent[]): string | undefined {
  const sizes: Record<string, string> = { SMALL: 'קטן', REGULAR: 'רגיל', LARGE: 'גדול', FOUR_DOOR: 'ארבע דלתות' };
  const corrections = events.filter(event => event.type === 'CORRECTION_APPLIED');
  const pieces = corrections.map(event => {
    if (typeof event.value === 'boolean') return (event.value ? 'עדכנתי שיש ' : 'עדכנתי שאין ') + event.label;
    const value = event.label.startsWith('גודל') ? sizes[event.value] ?? event.value : event.value;
    return `עדכנתי את ${event.label} ל־${value}`;
  });
  if (previous) {
    const added: string[] = [];
    for (const [index, item] of lead.moveDetails.items.entries()) {
      const old = previous.moveDetails.items[index];
      if (!item.type) continue;
      if (!old || !previous.moveDetails.items.some(row => row.type === item.type)) {
        if (item.type === 'box' && item.quantity) added.push(item.quantity === 1 ? 'ארגז אחד' : item.quantity + ' ארגזים');
        else if (item.quantity && item.quantity > 1 && Object.hasOwn(plural, item.type)) {
          added.push(item.quantity + ' ' + plural[item.type as keyof typeof plural]);
        } else added.push('את ' + itemLabel(lead, index));
      } else if (old?.type === item.type && item.description && old.description !== item.description) {
        pieces.push('עדכנתי את תיאור ' + itemLabel(lead, index) + ' (' + item.description + ')');
      }
    }
    if (added.length) pieces.push('הוספתי ' + joinList(added));
  }
  // The next question already names its own candidate. Mention only other
  // newly unresolved items, without repeating the same question twice.
  const followUp = lead.conversation?.followUp;
  const pending = lead.conversation?.possibleItems.filter(type => !previous?.conversation?.possibleItems.includes(type)
    && !(followUp?.kind === 'inclusion' && followUp.type === type)) ?? [];
  const notice = pending.length ? 'נשאר לברר אם להעביר גם את ' + pending.map(type => names[type]).join(' ואת ') + '.' : undefined;
  if (!pieces.length) return notice;
  const extra = events.length === 1 && events[0].type === 'EXTRA_INFORMATION_RECEIVED';
  return (corrections.length ? 'הבנתי, ' : extra ? 'קיבלתי, ' : '') + joinList(pieces) + '.' + (notice ? ' ' + notice : '');
}

function joinList(pieces: string[]) {
  const last = pieces.at(-1)!;
  return pieces.length > 1 ? pieces.slice(0, -1).join(', ') + (/^\d/u.test(last) ? ' ו־' : ' ו') + last : pieces[0];
}

export function buildConversationResponse(
  lead: Lead, requirements: RequirementEvaluation, acknowledgement?: string, previousLead?: Lead, events: ConversationEvent[] = [],
): ConversationResponse {
  const waitingForCustomer = events.some(event => event.type === 'CUSTOMER_WILL_CONFIRM_LATER');
  const pendingDimensions = requirements.requirements.filter(result => result.availability === 'TEMPORARILY_UNAVAILABLE');
  const finalPendingSummary = !requirements.nextQuestion && !waitingForCustomer && !requirements.readyForPricing
    && ['COLLECTING_INFORMATION', 'READY_FOR_PRICING'].includes(lead.status) && pendingDimensions.length > 0;
  const acknowledgements = new Set<string>();
  const changes = appliedChanges(previousLead, lead, events);
  if (changes) acknowledgements.add(changes);
  if (acknowledgement) acknowledgements.add(acknowledgement);
  for (const [index, item] of lead.moveDetails.items.entries()) {
    acknowledgement = undefined;
    const previous = previousLead?.moveDetails.items[index];
    const newlyUnavailable = item.photoStatus === 'NOT_AVAILABLE' && previous?.photoStatus !== 'NOT_AVAILABLE';
    const offeredNow = item.dimensionsAvailable === true && previous?.dimensionsAvailable !== true;
    const measurementsChanged = Object.entries(item.dimensions).some(([axis, value]) =>
      value !== null && value !== previous?.dimensions[axis as keyof typeof item.dimensions]);
    const complete = Object.values(item.dimensions).every(value => value !== null && Number.isFinite(value) && value > 0);
    if (item.dimensionsAvailable === false && previous?.dimensionsAvailable !== false && !complete) {
      const services = [item.requiresDisassembly === true && 'פירוק', item.requiresAssembly === true && 'הרכבה'].filter(Boolean);
      const dimensionsText = finalPendingSummary ? '' : `המידות של ${itemLabel(lead, index)} לא זמינות כרגע ונשארו להשלמה.`;
      const servicesText = services.length ? `נרשם הצורך ב${services.join(' ו')}.` : '';
      const message = [dimensionsText, servicesText].filter(Boolean).join(' ');
      if (message) acknowledgements.add(message);
    }
    if (item.photoStatus === 'NOT_AVAILABLE' && complete && (newlyUnavailable || measurementsChanged)) {
      acknowledgement = 'אין בעיה, המידות התקבלו.';
    } else if (offeredNow && !complete) {
      acknowledgement = 'אין בעיה, המידות יעזרו.';
    } else if (newlyUnavailable) {
      acknowledgement = 'אין בעיה, נמשיך בלי תמונה.';
    }
    if (acknowledgement) acknowledgements.add(acknowledgement);
  }
  for (const event of events.filter(event => event.type !== 'EXTRA_INFORMATION_RECEIVED' && event.type !== 'CORRECTION_APPLIED')) {
    const message = acknowledgeEvent(event);
    if (message) acknowledgements.add(message);
  }
  if (!acknowledgements.size && events.some(event => event.type === 'EXTRA_INFORMATION_RECEIVED')) {
    acknowledgements.add('מעולה, קיבלתי.');
  }
  acknowledgement = [...acknowledgements].join(' ') || undefined;
  let continuation = requirements.nextQuestion?.text;
  if (!continuation && !waitingForCustomer) {
    if (!['COLLECTING_INFORMATION', 'READY_FOR_PRICING'].includes(lead.status)) {
      continuation = 'העדכון נשמר בשיחת ההדגמה הזמנית בלבד. המשך טיפול או תיאום נעשים ידנית מחוץ להדגמה.';
    } else if (lead.conversation?.deferred.length || lead.conversation?.possibleItems.length) {
      continuation = acknowledgement ? undefined : 'נשארו פרטים פתוחים. אפשר להשלים אותם כאן או לבקש בדיקה של בעל העסק.';
    } else if (requirements.readyForPricing) {
      // Describe the next step; no external handoff or quote approval has actually happened.
      continuation = 'יש לי את הפרטים הדרושים. השלב הבא הוא בדיקה ותמחור על ידי הצוות.';
    } else {
      const pendingItemLabels = [...new Set(pendingDimensions.flatMap(result =>
        result.itemIndex === undefined ? [] : [itemLabel(lead, result.itemIndex)]))];
      const pendingLabel = pendingItemLabels.length ? ` של ${pendingItemLabels.join(' ו')}` : '';
      continuation = pendingDimensions.length
        ? `המידות${pendingLabel} נשארו להשלמה, והפרטים יעברו עכשיו לבדיקה ותמחור אצל בעל העסק.`
        : 'הפרטים יעברו עכשיו לבדיקה ותמחור אצל בעל העסק.';
    }
  }
  return {
    ...(acknowledgement ? { acknowledgement } : {}),
    responseText: [acknowledgement, continuation].filter(Boolean).join(' '),
  };
}
