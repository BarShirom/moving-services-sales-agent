import { createMoveItem } from '../createMoveItem.js';
import type { Lead } from '../lead.js';
import type { PossibleItem, Reply } from './targetedReply.js';
import type { TurnSignals } from './turnSignals.js';
import type { ConversationState } from './turnPolicy.js';
import { definiteItem, names } from '../itemDisplay.js';
import { commitRemoval, removalQuestion, removalScope, requestedScope, type RemovalScope } from './removal.js';
export { names } from '../itemDisplay.js';

export type PendingChange = { kind: 'remove'; items: PossibleItem[] } | { kind: 'clarify' } | { kind: 'cancel' } | { kind: 'human' };

export function itemLabel(lead: Lead, index: number): string {
  const type = lead.moveDetails.items[index]?.type;
  if (!type || !Object.hasOwn(names, type)) return `פריט ${index + 1}`;
  const rows = lead.moveDetails.items.filter(item => item.type === type);
  const fallback = names[type as PossibleItem];
  if (rows.length === 1) return fallback;
  const label = definiteItem(lead.moveDetails.items[index], fallback);
  return rows.filter(row => definiteItem(row, fallback) === label).length === 1 ? label : `פריט ${index + 1}`;
}

export function changeQuestion(change: PendingChange, lead: Lead): string {
  switch (change.kind) {
    case 'human': return 'לעצור את השיחה האוטומטית ולהמשיך בטיפול ידני בהדגמה?';
    case 'cancel': return 'להפסיק את איסוף הפרטים ולסמן בקשת ביטול לבדיקה ידנית בהדגמה?';
    default: return removalQuestion(lead, lead.conversation!.removalScope!);
  }
}

function propose(memory: ConversationState, scope: RemovalScope) {
  memory.removalScope = scope;
  memory.pendingChange = scope.targets.length ? { kind: 'remove', items: scope.types } : { kind: 'clarify' };
}

// An answer is consumed only by targetedReply for the actual last server question.
// A type is not a unique identifier if two inventory rows have that type.
export function updateInventory(previous: Lead, lead: Lead, signals: TurnSignals, reply: Reply, text: string): string | undefined {
  const memory: ConversationState = lead.conversation ??= { deferred: [], possibleItems: [], deferredItems: [] };
  const items = lead.moveDetails.items;
  const rows = (type: PossibleItem) => items.filter(row => row.type === type);
  const actions = new Map(signals.inventory.map(({ type, action }) => [type, action]));
  const messages: string[] = [];
  const pending = memory.pendingChange;
  const scope = memory.removalScope;
  if (reply.changeAnswer === false) {
    delete memory.pendingChange;
    delete memory.removalScope;
    return 'השארתי את הפרטים כפי שהם.';
  }
  if (reply.changeAnswer && pending?.kind === 'human') {
    delete memory.pendingChange;
  } else if (reply.changeAnswer && pending?.kind === 'cancel') {
    delete memory.pendingChange;
    memory.cancellationRequested = true;
    messages.push('בקשת הביטול סומנה לבדיקה ידנית בהדגמה. לא בוטלה הובלה בפועל.');
  } else if (reply.changeAnswer && pending?.kind === 'remove') {
    const message = scope && commitRemoval(lead, scope);
    delete memory.pendingChange;
    delete memory.removalScope;
    if (!message) propose(memory, removalScope(lead, pending.items));
    return message;
  } else if (reply.removalSelection && scope) {
    propose(memory, removalScope(lead, scope.types, reply.removalSelection));
    return;
  }

  if (reply.removalTarget) actions.set(reply.removalTarget, 'exclude');
  if (reply.inclusion) actions.set(reply.inclusion.type, reply.inclusion.confirmed ? 'include' : 'exclude');
  const removals = new Set<PossibleItem>();
  if (scope && scope.types.some(type => signals.keepItems.has(type))) {
    for (const type of scope.types) {
      if (signals.keepItems.has(type)) messages.push('השארתי את ' + names[type] + ' ברשימה.');
    }
    delete memory.pendingChange;
  }
  const ambiguous = signals.ambiguousRemoval;
  for (const [type, action] of actions) {
    const possible = memory.possibleItems.includes(type);
    if (action === 'protect' || (action === 'possible' && scope?.types.includes(type))) continue;
    // Opposing decisions may describe two different rows. Keep both while
    // resolving a unique target or asking which one, then require confirmation.
    if (action === 'possible' && signals.opposing.has(type) && rows(type).length > 1 && !possible) {
      removals.add(type);
      continue;
    }
    if (action === 'possible' || (action === 'include' && !possible && type === 'television')) {
      // Reconsidering an existing row also suspends pricing. Preserve its facts
      // until an explicit decision, including a separate confirmation to remove.
      if (!possible) memory.possibleItems.push(type);
      memory.deferredItems = memory.deferredItems.filter(other => other !== type);
      continue;
    }
    if (possible) {
      if (pending?.kind === 'clarify') delete memory.pendingChange;
      memory.possibleItems = memory.possibleItems.filter(other => other !== type);
      memory.deferredItems = memory.deferredItems.filter(other => other !== type);
      if (action === 'include') {
        if (!rows(type).length) items.push(createMoveItem(type));
        else if (previous.moveDetails.items.some(row => row.type === type)) messages.push('השארתי את ' + names[type] + ' ברשימה.');
      } else if (rows(type).length) removals.add(type);
      else messages.push(names[type] + ' לא ברשימת ההובלה.');
    } else if (action === 'exclude') {
      if (rows(type).length) removals.add(type);
      else messages.push(names[type] + ' לא ברשימת ההובלה.');
    }
  }
  if (signals.declineCallback) {
    delete memory.callbackTopics;
    delete memory.callbackRequested;
    messages.push('הבנתי, אין צורך בחזרה טלפונית.');
  } else if (signals.requests.has('callback')) {
    memory.callbackRequested = true;
    if (signals.serviceTopics.length) memory.callbackTopics = [...new Set([...memory.callbackTopics ?? [], ...signals.serviceTopics])];
  }
  if (signals.requests.has('service')) {
    memory.serviceAsked = true;
    if (signals.serviceTopics.length) memory.serviceTopics = [...new Set([...memory.serviceTopics ?? [], ...signals.serviceTopics])];
  }
  if (signals.removal) memory.removalAsked = true;
  if (signals.requests.has('cancel')) memory.pendingChange = { kind: 'cancel' };
  else if (signals.confirmHuman && !memory.pendingChange) memory.pendingChange = { kind: 'human' };
  else if (ambiguous) propose(memory, removalScope(lead, scope?.types ?? []));
  else if (removals.size) propose(memory, requestedScope(lead, [...removals], text));
  else if (scope && memory.pendingChange?.kind === 'remove') {
    // An incomplete or conflicting answer is not permission to carry forward
    // a selected unit. Ask for the target again before accepting another yes.
    propose(memory, removalScope(lead, scope.types));
  }
  if (!['remove', 'clarify'].includes(memory.pendingChange?.kind ?? '')) delete memory.removalScope;
  return messages.join(' ') || undefined;
}
