import { createMoveItem } from '../createMoveItem.js';
import type { Lead } from '../lead.js';
import { selectNextQuestion } from '../requirements/nextQuestion.js';
import type { NextQuestion, RequirementEvaluation } from '../requirements/types.js';
import { sameRequirement, type ConversationEvent } from './conversationEvents.js';
import { oneFridge, type PossibleItem, type Reply } from './targetedReply.js';
import { answerQuestion, type TurnSignals } from './turnSignals.js';

type Ref = NextQuestion['requirements'][number];
type FollowUp =
  | { kind: 'regular'; itemIndex: number; text: string }
  | { kind: 'retry'; targets: Ref[]; text: string }
  | { kind: 'inclusion'; type: PossibleItem; text: string; retried: boolean };

export interface ConversationState {
  followUp?: FollowUp;
  deferred: Ref[];
  possibleItems: PossibleItem[];
  deferredItems: PossibleItem[];
  removalAsked?: boolean;
}

const names = { television: 'הטלוויזיה', wardrobe: 'הארון' };

// Unknown inclusions are not inventory. An explicit answer to the active
// inclusion question adds a real item subject to the normal support checks.
export function updateInclusions(lead: Lead, signals: TurnSignals, reply: Reply) {
  const memory: ConversationState = lead.conversation ?? { deferred: [], possibleItems: [], deferredItems: [] };
  const item = reply.inclusion ?? (signals.excludeTV && memory.possibleItems.includes('television')
    ? { type: 'television' as const, confirmed: false } : undefined);
  if (item?.confirmed && !lead.moveDetails.items.some(entry => entry.type === item.type)) {
    lead.moveDetails.items.push(createMoveItem(item.type));
  }
  const additions = signals.possible.filter(type => !memory.possibleItems.includes(type));
  memory.possibleItems = [...memory.possibleItems, ...additions].filter(type =>
    item?.type !== type && !lead.moveDetails.items.some(entry => entry.type === type));
  memory.deferredItems = memory.deferredItems.filter(type =>
    memory.possibleItems.includes(type) && !signals.possible.includes(type));
  if (signals.removal) memory.removalAsked = true;
  if (memory.possibleItems.length || memory.removalAsked) lead.conversation = memory;
  if (item) return item.confirmed
    ? 'הוספתי את ' + names[item.type] + ' לרשימה.'
    : 'הבנתי, ' + names[item.type] + ' לא ברשימת ההובלה.';
  if (additions.some(type => memory.possibleItems.includes(type))) {
    return 'נשאר לברר אם להעביר גם את ' + additions.map(type => names[type]).join(' ואת ') + '.';
  }
}

function retryQuestion(lead: Lead, first: Ref, original: string): string {
  const side = first.id.startsWith('pickup.') ? 'האיסוף' : 'הפריקה';
  const label = first.id.split('.')[1];
  if (label === 'city') return 'נתחיל בשם העיר. באיזו עיר נקודת ' + side + '?';
  if (label === 'address') return 'אפשר לכתוב רק רחוב ומספר בית לכתובת ' + side + '?';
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
  if (deferred.length) postpone(deferred);
  else if (signals.defer && remaining.length && !answer) {
    postpone(remaining);
    message = 'אפשר להמשיך. השארתי את הפרט החסר להשלמה בהמשך.';
  }
  function choose() {
    return selectNextQuestion(evaluation.requirements.map(result =>
      memory.deferred.some(ref => sameRequirement(ref, result)) ? { ...result, question: null } : result));
  }
  let next = choose();
  // With no other useful question, an explicit request to resume can reopen a paused fact.
  if (!previous && !next && /^(?:אפשר להמשיך|נמשיך|אפשר לחזור לזה)[?.!]?$/u.test(text.trim())) {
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
  if (signals.photoWhy && next?.requirements[0].id === 'item.photo') {
    next.text = 'יש לך מידות, או שנמשיך בלי תמונה?';
  }
  const candidate = memory.possibleItems.find(type => !memory.deferredItems.includes(type));
  if (candidate && (!next || next.requirements[0]?.id === 'items')) {
    const retry = prior?.kind === 'inclusion' && prior.type === candidate;
    if (retry && (prior.retried || signals.defer)) {
      memory.deferredItems.push(candidate);
      message = 'נשאר לברר עם בעל העסק אם לכלול את ' + names[candidate] + ' לפני הצעת מחיר.';
    } else {
      const question = retry
        ? 'לכלול את ' + names[candidate] + ' בהובלה? אפשר לענות כן או לא.'
        : 'להעביר גם את ' + names[candidate] + '?';
      next = { text: question, requirements: [{ id: 'item.inclusion' }] };
      memory.followUp = { kind: 'inclusion', type: candidate, text: question, retried: retry };
    }
  }
  if (memory.followUp || memory.deferred.length || memory.possibleItems.length || memory.removalAsked) {
    lead.conversation = memory;
  } else delete lead.conversation;
  evaluation.nextQuestion = next;
  return message;
}
