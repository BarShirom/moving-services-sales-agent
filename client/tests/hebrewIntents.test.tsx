import '../../server/tests/offlineGuard.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationMessages } from '../src/ConversationMessages';
import { AgentState } from '../src/AgentState';
import { OwnerView } from '../src/OwnerView';
import { createMoveItem } from '../../server/src/domain/createMoveItem';
import { acceptCustomerResult, freshOwnerState, ownerSnapshot } from '../../server/src/demo/ownerWorkflow';
import { processCustomerMessageWithExtractor } from '../../server/src/domain/conversation/processCustomerMessage';
import { createAIExtractor } from '../../server/src/integrations/openai/extractMessageWithAI';
import type { AIExtraction } from '../../server/src/integrations/openai/schema';

// These are development examples. Only the injected transport knows the extracted moving facts.
// Keep the intent list empty to exercise the fallback on both turns, even with no captured inventory.
const opening = 'מעבירים מכונת כביסה אחת מהרצליה לרעננה. אולי נוסיף גם טלוויזיה. אפשר לנתק את המכונה מהמים?';
const screen = 'המסך נשאר בבית, להוביל רק את המכונה.';
const callback = 'אשמח שבעל העסק יתקשר אליי לגבי הניתוק.';
const followUps = { screen, callback, combined: screen + ' ' + callback };

const keep = { action: 'keep' } as const;
const set = <T,>(value: T) => ({ action: 'set' as const, value });
const location = (city?: string) => ({ city: city ? set(city) : keep, address: keep, floor: keep, elevator: keep });
function facts(washer: 'none' | 'type' | 'one', route = false): AIExtraction {
  return {
    intents: [],
    items: washer === 'none' ? [] : [{
      type: 'washing_machine', quantity: washer === 'one' ? set(1) : keep,
      sizeCategory: keep, photoStatus: keep, dimensionsAvailable: keep,
      dimensions: { width: keep, height: keep, depth: keep }, requiresDisassembly: keep, requiresAssembly: keep,
    }],
    pickup: location(route ? 'הרצליה' : undefined),
    dropoff: location(route ? 'רעננה' : undefined),
    requestedDate: keep, requestedTime: keep, specialAccessNotes: keep,
  };
}

type State = ReturnType<typeof freshOwnerState>;
async function turn(state: State, text: string, output: AIExtraction) {
  const { lead, nextQuestion } = state.customer;
  let requests = 0;
  const extractor = createAIExtractor({
    env: {},
    request: async () => {
      requests++;
      return { status: 'completed', output: [], output_parsed: structuredClone(output) };
    },
  });
  const result = await processCustomerMessageWithExtractor(lead, text, {
    lastQuestion: nextQuestion ?? undefined, referenceDate: '2026-12-17', extractor,
  });
  // A local-only reply can bypass the extractor only when it has no moving facts to update.
  if (output.items.length) assert.equal(requests, 1);
  else assert.ok(requests <= 1);
  return acceptCustomerResult(state, result, new Date('2026-12-17T10:00:00Z'));
}

function render(state: State) {
  const owner = ownerSnapshot(state);
  const { lead, quote, responseText, nextQuestion } = owner.customer;
  const never = () => { throw new Error('Rendering must not perform owner actions'); };
  const ui = JSDOM.fragment(renderToStaticMarkup(<>
    <ConversationMessages messages={lead.messages} quote={quote} />
    <OwnerView owner={owner} disabled={false} error="" act={never} recalculate={never} refresh={never} onReset={never} />
    <AgentState state={owner.customer} />
  </>));
  const reply = [...ui.querySelectorAll('.message.agent .message-text')].at(-1)?.textContent;
  assert.equal(reply, responseText);
  assert.ok(nextQuestion && reply.includes(nextQuestion.text));
  assert.doesNotMatch(reply, /₪|ננתק|נחזור אלי|נתקשר אלי|העברתי ל|שלחתי ל/u);
  assert.equal(lead.status, 'COLLECTING_INFORMATION');
  assert.equal(owner.pricingEvaluation, null);
  assert.equal(owner.quotes.length, 0);
  assert.equal(owner.actions.approve || owner.actions.adjust || owner.actions.recalculate, false);
  return ui;
}

function checkOwnerRequests(ui: DocumentFragment, callbackExpected: boolean) {
  for (const selector of ['#ownerBody .owner-requests', '.compactOwner .latest .owner-requests', '.review-list']) {
    const requests = ui.querySelector(selector)?.textContent;
    assert.ok(requests, selector);
    assert.match(requests, /שירות נוסף/u);
    assert.equal(requests.includes('בקשה לחזרה'), callbackExpected, selector);
  }
}

test('specific service, postponed pickup and tentative furniture survive the strict wire format and both owner layouts', async () => {
  const initial = facts('none', true);
  const item = facts('type').items[0];
  const evidence = 'מיטת יחיד, עדיין לא החלטתי';
  initial.items = [{ ...item, type: 'wardrobe', quantity: set(4) }, { ...item, type: 'bed' }];
  initial.intents = [{ kind: 'possible', item: 'bed', evidence }];
  const first = await turn(freshOwnerState(), 'ארון ארבע דלתות מהרצליה לרעננה. ' + evidence + '. האם אתם אורזים?', initial);
  const result = await turn(first, 'את כתובת האיסוף אברר בערב. תתקשרו אלי לגבי האריזה', facts('none'));
  const { lead, responseText, nextQuestion } = result.customer;
  assert.deepEqual(lead.moveDetails.items.map(i => [i.type, i.quantity]), [['wardrobe', null]]);
  assert.equal(lead.moveDetails.items[0].characteristics?.doorCount, 4);
  assert.deepEqual(lead.conversation?.possibleItems, ['bed']);
  assert.deepEqual(lead.conversation?.deferred, [{ id: 'pickup.address' }]);
  assert.equal(nextQuestion?.requirements.some(r => r.id === 'pickup.address'), false);
  assert.match(responseText, /לחזרה.*אריזה.*לא נשלחה/u);
  const ui = render(result);
  checkOwnerRequests(ui, true);
  for (const selector of ['#ownerBody .owner-requests', '.compactOwner .latest .owner-requests', '.review-list']) {
    assert.match(ui.querySelector(selector)!.textContent!, /אריזה/u);
  }
  assert.match(ui.querySelector('.review-list')!.textContent!, /מיטת יחיד.*לברר/u);
  assert.match(ui.querySelector('.review-list')!.textContent!, /להשלמה בהמשך.*איסוף/u);
  assert.match(ui.querySelector('.item-row')!.textContent!, /4 דלתות/u);
});

test('both owner layouts follow the exact current removal question and keep the other colors and quantities', async () => {
  const start = freshOwnerState();
  const rows = start.customer.lead.moveDetails.items = [
    ...(['אדומה', 'אפורה'] as const).map(color => ({
      ...createMoveItem('dresser'), quantity: 1, characteristics: { color }, description: color,
    })),
    { ...createMoveItem('chair'), quantity: 3 },
    { ...createMoveItem('box'), quantity: 7 },
  ];
  const proposal = facts('none');
  const evidence = 'תוציאו את השידה';
  proposal.intents = [{ kind: 'remove', item: 'dresser', evidence }];
  const clarify = await turn(start, evidence + ' בבקשה', proposal);
  const confirm = await turn(clarify, 'רק האפורה', facts('none'));
  assert.match(clarify.customer.nextQuestion!.text, /אדומה.*אפורה/u);
  assert.match(confirm.customer.nextQuestion!.text, /להסיר.*אפורה/u);
  assert.doesNotMatch(confirm.customer.nextQuestion!.text, /אדומה/u);
  for (const state of [clarify, confirm]) {
    const ui = render(state);
    const question = state.customer.nextQuestion!.text;
    assert.ok(ui.querySelector('.missing-list')?.textContent?.includes(state === clarify ? 'בחירת הפריטים להסרה' : 'אישור ההסרה מהרשימה'));
    for (const selector of ['.owner-next-action', '.compactOwner .latest', '.next-card p']) {
      assert.ok(ui.querySelector(selector)?.textContent?.includes(question), selector);
    }
    assert.deepEqual([...ui.querySelectorAll('.summary .item span')].map(el => el.textContent),
      ['שידה אדומה', 'שידה אפורה', '3 כיסאות', '7 ארגזים']);
    assert.match(ui.querySelector('.review-list')!.textContent!, /שידה אדומה.*שידה אפורה.*3 כיסאות/u);
    assert.deepEqual(state.customer.lead.moveDetails.items, rows);
  }
  const stale = structuredClone(confirm);
  stale.customer.nextQuestion!.confirmationId = clarify.customer.nextQuestion!.confirmationId;
  const outdated = render(stale);
  for (const selector of ['.owner-next-action', '.compactOwner .latest', '.next-card p']) {
    assert.ok(!outdated.querySelector(selector)?.textContent?.includes(stale.customer.nextQuestion!.text));
  }
  const done = render(await turn(confirm, 'כן', facts('none')));
  assert.deepEqual([...done.querySelectorAll('.summary .item span')].map(el => el.textContent),
    ['שידה אדומה', '3 כיסאות', '7 ארגזים']);
  assert.doesNotMatch(done.querySelector('.items-list')!.textContent!, /אפורה|chair/u);
});

test('owner item labels distinguish sizes, bed types and door counts, with ordinals only when labels collide', async () => {
  const start = freshOwnerState();
  start.customer.lead.moveDetails.items = [
    { ...createMoveItem('refrigerator'), sizeCategory: 'SMALL' },
    { ...createMoveItem('refrigerator'), sizeCategory: 'LARGE' },
    { ...createMoveItem('bed'), description: 'יחיד', characteristics: { bedType: 'SINGLE' } },
    { ...createMoveItem('bed'), description: 'זוגית', characteristics: { bedType: 'DOUBLE' } },
    { ...createMoveItem('wardrobe'), description: '2 דלתות', characteristics: { doorCount: 2 } },
    { ...createMoveItem('wardrobe'), description: '5 דלתות', characteristics: { doorCount: 5 } },
    createMoveItem('dresser'), createMoveItem('dresser'),
  ];
  const ui = render(await turn(start, 'המסלול מהרצליה לרעננה', facts('none', true)));
  assert.deepEqual([...ui.querySelectorAll('.summary .item span')].map(el => el.textContent), [
    'מקרר קטן', 'מקרר גדול', 'מיטת יחיד', 'מיטה זוגית', 'ארון 2 דלתות', 'ארון 5 דלתות',
    'שידה (פריט 7)', 'שידה (פריט 8)',
  ]);
  assert.match(ui.querySelector('.missing-list')!.textContent!, /מיטת היחיד.*המיטה הזוגית.*הארון עם 2 דלתות.*הארון עם 5 דלתות/u);
});

const openings = { full: facts('one', true), partial: facts('one'), empty: facts('none') };
const updates = { empty: facts('none'), washerOnly: facts('type'), repeatKnownCount: facts('one') };
for (const [level, initial] of Object.entries(openings)) {
  for (const [kind, text] of Object.entries(followUps)) {
    for (const [patch, update] of Object.entries(updates)) {
      // A callback alone supplies no item facts. The count repeat is a sensitivity check on a known value.
      if (kind === 'callback' && patch !== 'empty') continue;
      if (patch === 'repeatKnownCount' && level !== 'full') continue;

      test(`Hebrew customer and owner views: ${level} opening, ${kind}, ${patch} extraction`, async () => {
        const first = await turn(freshOwnerState(), opening, initial);
        assert.deepEqual(first.customer.lead.conversation?.possibleItems, ['television']);
        assert.match(first.customer.responseText, /ניתוק|לנתק/u);
        checkOwnerRequests(render(first), false);

        const second = await turn(first, text, update);
        const ui = render(second);
        const { lead, requirements, responseText, nextQuestion } = second.customer;
        const asksForCall = kind !== 'screen';
        const stillPending = kind === 'callback';
        assert.equal(lead.conversation?.callbackRequested === true, asksForCall);
        assert.deepEqual(lead.conversation?.possibleItems ?? [], stillPending ? ['television'] : []);
        assert.equal(requirements.missingRequired.some(r => r.id === 'item.inclusion'), stillPending);
        assert.equal(ui.querySelector('.review-list')?.textContent?.includes('טלוויזיה') ?? false, stillPending);
        if (!stillPending) {
          assert.match(responseText, /לא ברשימת/u);
          assert.ok(!nextQuestion?.requirements.some(r => r.id === 'item.inclusion'));
          assert.doesNotMatch(ui.querySelector('.owner-next-action')!.textContent!, /טלוויזיה/u);
        }
        if (asksForCall) {
          assert.match(responseText, /בקשת.*לחזרה/u);
          assert.match(responseText, /בהדגמה/u);
        }
        checkOwnerRequests(ui, asksForCall);
        const { moveDetails } = lead;
        if (level !== 'empty') assert.deepEqual(moveDetails, first.customer.lead.moveDetails);
        const expected = level !== 'empty' ? [['washing_machine', 1]] : patch === 'washerOnly' ? [['washing_machine', null]] : [];
        assert.deepEqual(moveDetails.items.map(item => [item.type, item.quantity]), expected);
        assert.equal(moveDetails.specialAccessNotes, null);
      });
    }
  }
}
