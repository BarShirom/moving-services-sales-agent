import { createMoveItem } from '../createMoveItem.js';
import type { Lead } from '../lead.js';
import type { PossibleItem, Reply } from './targetedReply.js';
import type { TurnSignals } from './turnSignals.js';
import { isItemType } from '../itemTypes.js';
import type { ConversationState } from './turnPolicy.js';

export const names: Record<PossibleItem, string> = {
  television: 'הטלוויזיה', wardrobe: 'הארון', refrigerator: 'המקרר', washing_machine: 'מכונת הכביסה',
  box: 'הארגזים', bed: 'המיטה', dresser: 'השידה',
};

export type PendingChange = { kind: 'remove'; items: PossibleItem[] } | { kind: 'clarify' } | { kind: 'cancel' } | { kind: 'human' };

export function changeQuestion(change: PendingChange): string {
  switch (change.kind) {
    case 'clarify': return 'איזה פריט להסיר? אפשר לציין את שם הפריט, או לענות לא כדי להשאיר את הרשימה כמו שהיא.';
    case 'human': return 'לעצור את השיחה האוטומטית ולהמשיך בטיפול ידני בהדגמה?';
    case 'cancel': return 'להפסיק את איסוף הפרטים ולסמן בקשת ביטול לבדיקה ידנית בהדגמה?';
    case 'remove': return 'להסיר מהרשימה את ' + change.items.map(type => names[type]).join(' ואת ') + '? ההסרה תחול על כל הכמות הרשומה.';
  }
}

// An answer is consumed only by targetedReply for the actual last server question.
// A type is not a unique identifier if two inventory rows have that type.
export function updateInventory(previous: Lead, lead: Lead, signals: TurnSignals, reply: Reply): string | undefined {
  const memory: ConversationState = lead.conversation ??= { deferred: [], possibleItems: [], deferredItems: [] };
  const items = lead.moveDetails.items;
  const rows = (type: PossibleItem) => items.filter(row => row.type === type);
  const actions = new Map(signals.inventory.map(({ type, action }) => [type, action]));
  const messages: string[] = [];
  const pending = memory.pendingChange;
  if (reply.changeAnswer === false) {
    delete memory.pendingChange;
    messages.push('השארתי את הפרטים כפי שהם.');
  } else if (reply.changeAnswer && pending?.kind === 'human') {
    delete memory.pendingChange;
  } else if (reply.changeAnswer && pending?.kind === 'cancel') {
    delete memory.pendingChange;
    memory.cancellationRequested = true;
    messages.push('בקשת הביטול סומנה לבדיקה ידנית בהדגמה. לא בוטלה הובלה בפועל.');
  } else if (reply.changeAnswer && pending?.kind === 'remove') {
    if (pending.items.every(type => rows(type).length === 1)) {
      lead.moveDetails.items = items.filter(item => !pending.items.some(type => type === item.type));
      // References are indices. Never apply one item's postponed question to another.
      memory.deferred = memory.deferred.filter(ref => ref.itemIndex === undefined);
      delete memory.pendingChange;
      messages.push('הסרתי מהרשימה את ' + pending.items.map(type => names[type]).join(' ואת ') + '.');
    } else memory.pendingChange = { kind: 'clarify' };
  }

  if (reply.removalTarget) actions.set(reply.removalTarget, 'exclude');
  if (reply.inclusion) actions.set(reply.inclusion.type, reply.inclusion.confirmed ? 'include' : 'exclude');
  const removals: PossibleItem[] = [];
  const additions: PossibleItem[] = [];
  let ambiguous = signals.ambiguousRemoval;
  for (const [type, action] of actions) {
    const possible = memory.possibleItems.includes(type);
    if (action === 'protect') continue;
    if (action === 'possible' || (action === 'include' && !possible && type === 'television')) {
      if (!possible && !rows(type).length) {
        memory.possibleItems.push(type);
        additions.push(type);
      }
      memory.deferredItems = memory.deferredItems.filter(other => other !== type);
      continue;
    }
    if (possible) {
      if (pending?.kind === 'clarify') delete memory.pendingChange;
      memory.possibleItems = memory.possibleItems.filter(other => other !== type);
      memory.deferredItems = memory.deferredItems.filter(other => other !== type);
      if (action === 'include') {
        if (!rows(type).length) items.push(createMoveItem(type));
        messages.push('הוספתי את ' + names[type] + ' לרשימה.');
      } else messages.push('הבנתי, ' + names[type] + ' לא ברשימת ההובלה.');
    } else if (action === 'exclude') {
      if (rows(type).length === 1) removals.push(type);
      else if (rows(type).length > 1) ambiguous = true;
      else messages.push(names[type] + ' לא ברשימת ההובלה.');
    }
  }
  if (signals.requests.has('add')) {
    const added = items.flatMap(({ type }) => isItemType(type)
      && !previous.moveDetails.items.some(row => row.type === type)
      && !previous.conversation?.possibleItems.includes(type) ? [names[type]] : []);
    if (added.length) messages.push('הוספתי את ' + added.join(' ואת ') + ' לרשימה.');
  }
  if (additions.length) messages.push('נשאר לברר אם להעביר גם את ' + additions.map(type => names[type]).join(' ואת ') + '.');
  if (signals.declineCallback) {
    delete memory.callbackRequested;
    messages.push('הבנתי, אין צורך בחזרה טלפונית.');
  } else if (signals.requests.has('callback')) memory.callbackRequested = true;
  if (signals.requests.has('service')) memory.serviceAsked = true;
  if (signals.removal) memory.removalAsked = true;
  if (signals.requests.has('cancel')) memory.pendingChange = { kind: 'cancel' };
  else if (signals.confirmHuman && !memory.pendingChange) memory.pendingChange = { kind: 'human' };
  else if (ambiguous) memory.pendingChange = { kind: 'clarify' };
  else if (removals.length) memory.pendingChange = { kind: 'remove', items: removals };
  return messages.join(' ') || undefined;
}
