import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import type { ExtractionResult, ConversationIntent } from '../src/domain/extraction/types.js';
import type { Lead } from '../src/domain/lead.js';
import { recognizeIntents } from '../src/domain/conversation/intents.js';
import { acceptCustomerResult, freshOwnerState, ownerSnapshot } from '../src/demo/ownerWorkflow.js';

const proposal = (kind: ConversationIntent['kind'], evidence: string, item: ConversationIntent['item'] = null) =>
  ({ kind, evidence, item });
function chat(lead = createLead()) {
  let state = freshOwnerState();
  state.customer.lead = lead;
  state.customer.nextQuestion = evaluateRequirements(lead).nextQuestion;
  return async (text: string, facts: ExtractionResult = {}) => {
    const result = await processCustomerMessageWithExtractor(state.customer.lead, text, {
      lastQuestion: state.customer.nextQuestion ?? undefined, extractor: () => facts,
    });
    state = acceptCustomerResult(state, result);
    const view = ownerSnapshot(state);
    assert.equal(view.customer.responseText, view.customer.lead.messages.at(-1)?.text);
    return view.customer;
  };
}

function withItems(...items: string[]): Lead {
  const lead = createLead();
  lead.moveDetails.items = items.map(type => createMoveItem(type));
  return lead;
}

test('validated proposals express several requests with independently validated facts', async () => {
  const send = chat(withItems('refrigerator'));
  const answer = await send('לצרף גם שידה. עושים איטום? רוצה שירימו לי טלפון. אפשר אומדן?', {
    intents: [proposal('add','לצרף גם שידה','dresser'), proposal('service','עושים איטום'),
      proposal('callback','שירימו לי טלפון'),proposal('price','אפשר אומדן')],
    moveDetails: {items:[{type:'dresser',quantity:1}]},
  });
  assert.deepEqual(answer.lead.moveDetails.items.map(item => item.type),['refrigerator','dresser']);
  assert.match(answer.responseText, /לחזרה/);
  assert.match(answer.responseText, /שירות/);
  assert.match(answer.responseText, /המחיר תלוי/);
  assert.equal(answer.lead.conversation?.serviceAsked,true);
  assert.equal(answer.lead.conversation?.callbackRequested,true);
  assert.doesNotMatch(answer.responseText,/₪|מובטח|נבצע|נתקשר/);
  assert.equal(answer.lead.moveDetails.specialAccessNotes,null);
});

test('a confirmed type can be removed with explicit confirmation while another is added and facts change', async () => {
  const original = withItems('bed','washing_machine');
  original.moveDetails.pickup.floor = 5;
  const send = chat(original);
  const pending = await send('תסירו את המיטה ותוסיפו ארון. טעיתי, אוספים מקומה 7.', {
    intents: [proposal('remove','תסירו את המיטה','bed'),proposal('add','תוסיפו ארון','wardrobe'),proposal('correct','טעיתי')],
    moveDetails:{items:[{type:'bed',quantity:99},{type:'wardrobe'}],pickup:{floor:7}},
  });
  assert.equal(pending.lead.moveDetails.items[0].quantity,null);
  assert.match(pending.responseText,/קומת האיסוף.*7/);
  assert.match(pending.nextQuestion!.text,/להסיר.*המיטה/);
  assert.equal(pending.requirements.readyForPricing,false);
  const done = await send('כן');
  assert.deepEqual(done.lead.moveDetails.items.map(i=>i.type),['washing_machine','wardrobe']);
  assert.equal(done.lead.moveDetails.pickup.floor,7);
  assert.match(done.responseText,/הסרתי/);
  assert.doesNotMatch(done.responseText,/עדכנתי.*סוג/);
  assert.equal(original.moveDetails.pickup.floor,5);
  assert.equal(original.moveDetails.items[0].type,'bed');
});

test('a pronoun cannot select an item and yes cannot resolve an unidentified target', async () => {
  const send = chat(withItems('refrigerator','wardrobe'));
  const question = await send('תורידו אותו מהרשימה', {
    intents:[proposal('remove','תורידו אותו','wardrobe')],moveDetails:{items:[{type:'wardrobe',quantity:7}]},
  });
  assert.match(question.nextQuestion!.text,/איזה פריט/);
  assert.equal((await send('כן')).lead.moveDetails.items.length,2);
  const selected = await send('את הארון');
  assert.match(selected.nextQuestion!.text,/להסיר.*הארון/);
  assert.equal((await send('כן')).lead.moveDetails.items[0].type,'refrigerator');
  assert.equal((await send('מה התעריף?')).lead.moveDetails.items.length,1);
});

test('duplicate inventory rows cannot be silently removed even with a confident proposal', async () => {
  const send = chat(withItems('bed','bed'));
  const pending = await send('תוציאו את המיטה מהרשימה',{intents:[proposal('exclude','המיטה','bed')]});
  assert.equal(pending.lead.conversation?.pendingChange?.kind,'clarify');
  assert.equal((await send('כן')).lead.moveDetails.items.length,2);
  assert.equal((await send('לא')).lead.conversation?.pendingChange,undefined);
});

test('an explicit decision about one candidate preserves the other, even with misleading patches', async () => {
  const send = chat(withItems('washing_machine'));
  const first = await send('ייתכן שנעביר ארון. יש מצב שניקח שידה.', {
    moveDetails:{items:[{type:'wardrobe'},{type:'dresser'}]},intents:[proposal('possible','יש מצב שניקח שידה','dresser')],
  });
  assert.deepEqual(first.lead.conversation?.possibleItems,['wardrobe','dresser']);
  const next = await send('הארון נשאר אצל ההורים. תכללו גם את השידה.', {
    intents:[proposal('exclude','הארון נשאר','wardrobe'),proposal('confirm','תכללו גם את השידה','dresser')],
    moveDetails:{items:[{type:'wardrobe',quantity:9},{type:'dresser',quantity:1}]},
  });
  assert.deepEqual(next.lead.moveDetails.items.map(item=>item.type),['washing_machine','dresser']);
  assert.ok(!next.lead.conversation?.possibleItems.length);
  assert.match(next.responseText,/הארון לא ברשימת/);
  assert.match(next.responseText,/הוספתי את השידה/);
});

for (const [name,type] of [['הארון','wardrobe'],['המסך','television'],['המיטה','bed']] as const) {
  test('preserve tentative '+type+' for hypothetical, negative and ambiguous decisions',async () => {
    for (const text of [name+' נשאר כאן?', 'אם '+name+' נשאר כאן, כמה זה יעלה?',
      'אני לא רוצה להסיר את '+name, name+' נשאר אם השותף יסכים', 'אל תורידו את '+name]) {
      const send = chat(withItems('washing_machine'));
      await send('אולי נוסיף גם את '+name);
      const next = await send(text,{intents:[proposal('exclude',name,type)]});
      assert.deepEqual(next.lead.conversation?.possibleItems,[type],text);
      assert.deepEqual(next.lead.moveDetails.items.map(i=>i.type),['washing_machine']);
      assert.doesNotMatch(next.responseText,/לא ברשימת|הסרתי/u);
    }
  });
}

test('a callback can be withdrawn and never displaces a separate correction or implies external contact', async () => {
  const lead = withItems('box');
  lead.moveDetails.items[0].quantity = 7;
  const send = chat(lead);
  const asked = await send('אשמח שתיצרו קשר איתי. ספרתי שוב ויש 11 ארגזים', {
    intents:[proposal('callback','שתיצרו קשר איתי'),proposal('correct','ספרתי שוב','box')],
    moveDetails:{items:[{type:'box',quantity:11}]},
  });
  assert.equal(asked.lead.moveDetails.items[0].quantity,11);
  assert.equal(asked.lead.conversation?.callbackRequested,true);
  assert.match(asked.responseText,/לחזרה.*לא נשלחה/);
  const withdrawn = await send('אל תתקשרו אלי. לא ביקשתי נציג.', {intents:[proposal('callback','תתקשרו אלי'),proposal('human','נציג')]});
  assert.ok(!withdrawn.lead.conversation?.callbackRequested);
  assert.notEqual(withdrawn.lead.status,'HUMAN_HANDOFF');
});

test('evidence in a negated clause never acts on its neighbouring affirmative clause', async () => {
  const send = chat(withItems('washing_machine'));
  const result = await send('לא צריך שיחזרו אליי, באיסוף קומה 6', {
    intents:[proposal('callback','שיחזרו אליי, באיסוף קומה 6')],moveDetails:{pickup:{floor:6}},
  });
  assert.equal(result.lead.moveDetails.pickup.floor,6);
  assert.ok(!result.lead.conversation?.callbackRequested);
});

test('service inquiries neither add inventory nor prescribe billable work', async () => {
  const send = chat(withItems('box'));
  const question = await send('אתם גם מרכיבים מיטה? האם יש לכם מנוף? מה העלות?',{
    moveDetails:{items:[{type:'bed',requiresAssembly:true}]},
  });
  assert.equal(question.lead.moveDetails.items.length,1);
  assert.equal(question.lead.conversation?.serviceAsked,true);
  assert.match(question.responseText,/צריך לבדוק.*המחיר תלוי/);
  assert.doesNotMatch(question.responseText,/₪|יש לנו|זמין|נרכיב/);
  const negative = await chat(withItems('washing_machine'))('לא צריך לנתק את המכונה');
  assert.ok(!negative.lead.conversation?.pendingChange);
  assert.equal(negative.lead.moveDetails.items[0].requiresDisassembly,null);
});

test('model-only human and cancellation intents need explicit confirmation',async () => {
  for(const [kind,text] of [['human','יש כאן מישהו אמיתי?'],['cancel','בואו נסגור את הפנייה הזאת']] as const) {
    const send = chat(withItems('refrigerator'));
    const proposalOnly = await send(text,{intents:[proposal(kind,text)]});
    assert.equal(proposalOnly.lead.status,'COLLECTING_INFORMATION');
    assert.equal(proposalOnly.lead.conversation?.pendingChange?.kind,kind);
    assert.equal((await send('כן')).lead.status,'HUMAN_HANDOFF');
  }
});

test('deferral and pricing coexist without marking missing information satisfied',async () => {
  const lead=withItems('bed');
  lead.moveDetails.pickup={city:'ירושלים',address:'בדיקה 2',floor:1,elevator:null};
  const next=await chat(lead)('את זה אברר מאוחר יותר. יש צפי למחיר?', {
    intents:[proposal('defer','אברר מאוחר יותר'),proposal('price','צפי למחיר')],
  });
  assert.ok(next.requirements.missingRequired.some(req=>req.id==='pickup.elevator'));
  assert.ok(next.lead.conversation?.deferred.some(req=>req.id==='pickup.elevator'));
  assert.equal(next.nextQuestion?.requirements[0].id,'dropoff.city');
  assert.match(next.responseText,/מחיר.*בהמשך/);
});

test('statements about other people, carrying instructions and pricing hypotheticals are not authorizations',()=>{
  for (const text of ['אחותי תחזור אליי מחר', 'השותף יתקשר אליכם', 'למה כתוב לדבר עם נציג?',
    'לא רוצה לבטל את ההובלה', 'לא צריך לדבר עם נציג', 'עדכנתי על השיחה עם הנציג מאתמול']) {
    const {requests} = recognizeIntents(text);
    for(const intent of ['cancel','callback','human'] as const) assert.ok(!requests.has(intent),text);
  }
  for(const text of ['צריך להוריד את המקרר שתי קומות','להוציא את המכונה דרך החלון','כמה יעלה בלי הארון?']) {
    assert.ok(!recognizeIntents(text).inventory.some(x=>x.action==='exclude'),text);
  }
  assert.ok(recognizeIntents('כמה יעלה בלי הארון?').requests.has('price'));
  assert.ok(!recognizeIntents('תבטלו את המיטה').requests.has('cancel'));
});
test('definite compound nouns distinguish staying on the list from staying at home', async () => {
  const send = chat(withItems('washing_machine','refrigerator'));
  const change = await send('תורידו מהרשימה את מכונת הכביסה. המקרר נשאר בהובלה.');
  assert.deepEqual(change.lead.conversation?.pendingChange, {kind:'remove',items:['washing_machine']});
  const kept = await send('לא');
  assert.deepEqual(kept.lead.moveDetails.items.map(item=>item.type),['washing_machine','refrigerator']);
  const both = await send('בלי מכונת הכביסה והמקרר');
  assert.deepEqual(both.lead.conversation?.pendingChange, {kind:'remove',items:['washing_machine','refrigerator']});
  const removed = await send('כן');
  assert.deepEqual(removed.lead.moveDetails.items,[]);
  assert.equal(removed.nextQuestion?.requirements[0].id,'items');
});
