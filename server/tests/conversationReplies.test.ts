import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLead } from '../src/domain/createLead.js';
import { createMoveItem } from '../src/domain/createMoveItem.js';
import { normalizeRequestedDate } from '../src/domain/extraction/normalizeRequestedDate.js';
import { israelReferenceDate } from '../src/config/referenceDate.js';
import { processCustomerMessageWithExtractor } from '../src/domain/conversation/processCustomerMessage.js';
import { applyUnavailablePhotoReply } from '../src/domain/conversation/photoReply.js';
import { evaluateRequirements } from '../src/domain/requirements/evaluateRequirements.js';
import { createAIExtractor } from '../src/integrations/openai/extractMessageWithAI.js';
import { convertAIExtraction } from '../src/integrations/openai/convertExtraction.js';
import { AIExtractionError } from '../src/integrations/openai/errors.js';
import type { AIExtraction } from '../src/integrations/openai/schema.js';
import type { NextQuestion } from '../src/domain/requirements/types.js';

function readyLead(date: string | null = '2026-09-16') {
  const lead = createLead();
  const fridge = createMoveItem('refrigerator');
  fridge.sizeCategory = 'LARGE';
  const boxes = createMoveItem('box');
  boxes.quantity = 15;
  lead.moveDetails.items = [fridge, boxes];
  lead.moveDetails.pickup = { city: 'רמת גן', address: 'ביאליק 20', floor: 2, elevator: false };
  lead.moveDetails.dropoff = { city: 'תל אביב', address: 'רוטשילד 1', floor: 1, elevator: false };
  lead.moveDetails.requestedDate = date;
  return lead;
}
const photoQuestion: NextQuestion = { text: 'אפשר לצרף תמונה של המקרר (פריט 1) לבדיקה?', requirements: [{ id: 'item.photo', itemIndex: 0 }] };
const keep = () => ({ action: 'keep' as const });

for (const [text, expected] of [
  ['10/10', '2026-10-10'], ['10/10/2026', '2026-10-10'],
  ['10.10', '2026-10-10'], ['10.10.2026', '2026-10-10'],
  ['06/10', '2027-10-06'], ['07/10', '2026-10-07'],
]) {
  test(`active date question accepts ${text} without depending on an AI extraction`, async () => {
    const lead = readyLead(null);
    const before = structuredClone(lead);
    const question = evaluateRequirements(lead).nextQuestion!;
    assert.equal(question.text, 'באיזה תאריך תרצו לבצע את ההובלה?');
    const result = await processCustomerMessageWithExtractor(lead, text, {
      lastQuestion: question, referenceDate: '2026-10-07',
      extractor: () => { throw new AIExtractionError('REQUEST_FAILED', 'Provider unavailable'); },
    });
    assert.equal(result.lead.moveDetails.requestedDate, expected);
    assert.deepEqual(result.lead.moveDetails, { ...before.moveDetails, requestedDate: expected });
    assert.deepEqual(lead, before);
    assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 0 }]);
    assert.ok(!result.requirements.missingRequired.some(requirement => requirement.id === 'requestedDate'));
    assert.doesNotMatch(result.responseText, /באיזה תאריך/);
  });
}

function dateOutput(value: string): AIExtraction {
  return {
    items: [], pickup: { city: keep(), address: keep(), floor: keep(), elevator: keep() },
    dropoff: { city: keep(), address: keep(), floor: keep(), elevator: keep() },
    requestedDate: { action: 'set', value }, requestedTime: keep(), specialAccessNotes: keep(), intents: [],
  };
}

test('date shortcut leaves compound replies, corrections and other questions to extraction', async () => {
  const dateQuestion: NextQuestion = { text: 'באיזה תאריך תרצו לבצע את ההובלה?', requirements: [{ id: 'requestedDate' }] };
  const scenarios = [
    { text: '10/10', question: undefined, knownDate: null },
    { text: '10/10', question: photoQuestion, knownDate: null },
    { text: 'מחר', question: undefined, knownDate: null },
    { text: 'מחר', question: photoQuestion, knownDate: null },
    { text: '10/10', question: { text: 'תאריך ושעה?', requirements: [{ id: 'requestedDate' }, { id: 'dropoff.floor' }] } as NextQuestion, knownDate: null },
    { text: '10/10 וגם 20 ארגזים', question: dateQuestion, knownDate: null },
    { text: 'בעצם 10/10', question: dateQuestion, knownDate: '2026-10-09' },
    { text: '10/10', question: dateQuestion, knownDate: '2026-10-09' },
  ];
  for (const scenario of scenarios) {
    const lead = readyLead(scenario.knownDate);
    let calls = 0;
    const result = await processCustomerMessageWithExtractor(lead, scenario.text, {
      lastQuestion: scenario.question, referenceDate: '2026-10-07',
      extractor: input => { calls++; assert.equal(input.text, scenario.text); return {}; },
    });
    assert.equal(calls, 1, scenario.text);
    assert.equal(result.lead.moveDetails.requestedDate, scenario.knownDate);
  }
});

test('active yearless date requires reference context; explicit year does not', async () => {
  const lead = readyLead(null);
  const lastQuestion = evaluateRequirements(lead).nextQuestion!;
  let calls = 0;
  const extractor = () => { calls++; return {}; };
  const unresolved = await processCustomerMessageWithExtractor(lead, '10/10', { lastQuestion, extractor });
  assert.equal(unresolved.lead.moveDetails.requestedDate, null);
  assert.equal(calls, 0);
  assert.match(unresolved.responseText, /תאריך מלא.*יום\/חודש\/שנה/u);
  const resolved = await processCustomerMessageWithExtractor(lead, ' 10.10.2026 ', { lastQuestion, extractor });
  assert.equal(resolved.lead.moveDetails.requestedDate, '2026-10-10');
  assert.equal(calls, 0);
});

test('invalid explicit dates and invalid reference dates fail without mutating any Lead information', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  for (const [text, referenceDate] of [['31/02', '2026-10-07'], ['29/02/2026', '2026-10-07'], ['10/10', '2026-02-30']]) {
    await assert.rejects(processCustomerMessageWithExtractor(lead, text, {
      lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate,
      extractor: () => { assert.fail('Do not send invalid explicit calendar dates to the model'); },
    }), RangeError);
    assert.deepEqual(lead, before);
  }
});

for (const input of ['16/09', '16/09/2026', '16.09', '16.09.2026']) {
  test(`${input} in a sentence normalizes through the AI boundary and progresses from date to photo`, async () => {
    const text = `בתאריך ${input}`;
    const lead = readyLead(null);
    const before = structuredClone(lead);
    const question = evaluateRequirements(lead).nextQuestion!;
    const extractor = createAIExtractor({ request: async request => {
      assert.ok(Array.isArray(request.input));
      const message = request.input[0];
      assert.ok('content' in message && typeof message.content === 'string');
      const context = JSON.parse(message.content);
      assert.equal(context.referenceDate, '2026-09-15');
      assert.equal(context.latestCustomerMessage, text);
      assert.equal(context.lastQuestion.requirements[0].id, 'requestedDate');
      return { status: 'completed', output: [], output_parsed: dateOutput(input) };
    } });
    const result = await processCustomerMessageWithExtractor(lead, text, {
      extractor, lastQuestion: question, referenceDate: '2026-09-15',
    });
    assert.deepEqual(lead, before);
    assert.equal(result.lead.moveDetails.requestedDate, '2026-09-16');
    assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 0 }]);
    assert.equal(result.requirements.readyForPricing, true);
    assert.match(result.acknowledgement!, /רשמתי.*16\/09\/2026/u);
    assert.equal(result.responseText, `${result.acknowledgement} ${result.nextQuestion?.text}`);
    assert.ok(!result.requirements.missingRequired.some(requirement => requirement.id === 'requestedDate'));
  });
}

for (const [value, reference, expected] of [
  ['16/09', '2026-09-16', '2026-09-16'],
  ['16/09', '2026-09-17', '2027-09-16'],
  ['01/01', '2026-12-31', '2027-01-01'],
  ['31.12', '2026-12-31', '2026-12-31'],
  ['16/09/2025', '2026-09-15', '2025-09-16'],
  ['29/02', '2027-03-01', '2028-02-29'],
  ['29.02.2028', '2026-01-01', '2028-02-29'],
  ['2026-09-16', '2026-09-15', '2026-09-16'],
]) {
  test(`date policy ${value} relative to ${reference} gives ${expected}`, () => {
    assert.equal(normalizeRequestedDate(value, reference), expected);
  });
}

test('missing reference leaves a yearless date unresolved while explicit full dates work', () => {
  assert.equal(normalizeRequestedDate('16/09'), undefined);
  assert.deepEqual(convertAIExtraction(dateOutput('16/09'), readyLead(null)), {});
  assert.equal(normalizeRequestedDate('16/09/2026'), '2026-09-16');
});

test('invalid calendar dates, mixed separators, unsupported relative dates, and non-leap selected years are rejected', () => {
  for (const value of ['31/04', '31.04.2026', '29/02/2026', '29/02', '16/09.2026', '16/09/26', '32/09', 'יום חמישי', 'מחר או מחרתיים', 'לא מחר', 'מחר אבדוק ואעדכן']) {
    assert.throws(() => normalizeRequestedDate(value, '2026-01-01'), RangeError);
    assert.throws(() => convertAIExtraction(dateOutput(value), readyLead(null), { referenceDate: '2026-01-01' }),
      (error: unknown) => error instanceof AIExtractionError && error.code === 'INVALID_EXTRACTION');
  }
  assert.throws(() => normalizeRequestedDate('16/09', '2026-02-30'), RangeError);
});

test('normalized date updates retain correction semantics', () => {
  const lead = readyLead();
  assert.equal(convertAIExtraction(dateOutput('16/09/2026'), lead).moveDetails?.requestedDate, '2026-09-16');
  assert.throws(() => convertAIExtraction(dateOutput('17/09/2026'), lead), AIExtractionError);
  const corrected = dateOutput('17/09');
  corrected.requestedDate = { action: 'correct', value: '17/09' };
  assert.equal(convertAIExtraction(corrected, lead, { referenceDate: '2026-09-15' }).moveDetails?.requestedDate, '2026-09-17');
});

test('application reference date follows Jerusalem midnight rather than UTC or host locale', () => {
  assert.equal(israelReferenceDate(new Date('2026-09-15T20:59:00Z')), '2026-09-15');
  assert.equal(israelReferenceDate(new Date('2026-09-15T21:01:00Z')), '2026-09-16');
});

for (const reply of ['אין', 'אין לי', 'אין תמונה', 'אין לי תמונה', 'אין לי כרגע', 'לא', 'לא כרגע']) {
  test(`photo request followed by ${reply} updates availability, acknowledges and never repeats`, async () => {
    const lead = readyLead();
    const before = structuredClone(lead);
    const result = await processCustomerMessageWithExtractor(lead, reply, {
      lastQuestion: photoQuestion,
      extractor: () => { assert.fail('A precise negative photo answer needs no AI call'); },
    });
    assert.deepEqual(lead, before);
    assert.equal(result.lead.moveDetails.items[0].photoStatus, 'NOT_AVAILABLE');
    assert.equal(result.lead.moveDetails.items[1].photoStatus, 'NOT_APPLICABLE');
    assert.equal(result.nextQuestion, null);
    assert.match(result.acknowledgement!, /נמשיך בלי תמונה/);
    assert.equal(result.responseText, `${result.acknowledgement} יש לי את הפרטים הדרושים. השלב הבא הוא בדיקה ותמחור על ידי הצוות.`);
    assert.doesNotMatch(result.responseText, /אפשר לצרף/);
    assert.equal(result.lead.status, 'READY_FOR_PRICING');
    assert.equal(result.requirements.pendingReview.length, 1);
    assert.equal(result.requirements.pendingReview[0].question, null);
    assert.equal(result.requirements.pendingReview[0].status, 'MISSING');
  });
}

test('photo acknowledgement is combined with the next missing pricing question', async () => {
  const lead = readyLead();
  lead.moveDetails.dropoff.elevator = null;
  const result = await processCustomerMessageWithExtractor(lead, 'אין', { lastQuestion: photoQuestion, extractor: () => ({}) });
  assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'dropoff.elevator' }]);
  assert.equal(result.responseText, `${result.acknowledgement} ${result.nextQuestion?.text}`);
});

test('photo acknowledgement advances to another pending item photo without changing it', async () => {
  const lead = readyLead();
  const second = createMoveItem('refrigerator');
  second.sizeCategory = 'REGULAR';
  lead.moveDetails.items.push(second);
  const result = await processCustomerMessageWithExtractor(lead, 'אין', { lastQuestion: photoQuestion, extractor: () => ({}) });
  assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 2 }]);
  assert.equal(result.lead.moveDetails.items[2].photoStatus, 'REQUIRED');
  assert.equal(result.responseText, `${result.acknowledgement} ${result.nextQuestion?.text}`);
});

test('a random לא outside the photo question never changes photo availability', async () => {
  const lead = readyLead();
  lead.moveDetails.dropoff.elevator = null;
  const result = await processCustomerMessageWithExtractor(lead, 'לא', {
    lastQuestion: { text: 'האם יש מעלית בכתובת הפריקה?', requirements: [{ id: 'dropoff.elevator' }] },
    extractor: () => ({ moveDetails: { dropoff: { elevator: false } } }),
  });
  assert.equal(result.lead.moveDetails.dropoff.elevator, false);
  assert.equal(result.lead.moveDetails.items[0].photoStatus, 'REQUIRED');
  assert.equal(result.acknowledgement, undefined);
  assert.equal(applyUnavailablePhotoReply(lead, 'לא'), undefined);
});

test('uncertain, multi-fact, malformed-context and already-received photo replies are not forced into unavailable', () => {
  const lead = readyLead();
  for (const reply of ['אין?', 'אולי אין לי', 'אין תמונה, והכתובת השתנתה', 'יש לי תמונה']) {
    assert.equal(applyUnavailablePhotoReply(lead, reply, photoQuestion), undefined);
  }
  for (const itemIndex of [-1, 20, 0.5]) {
    assert.equal(applyUnavailablePhotoReply(lead, 'אין', { text: '', requirements: [{ id: 'item.photo', itemIndex }] }), undefined);
  }
  lead.moveDetails.items[0].photoStatus = 'RECEIVED';
  assert.equal(applyUnavailablePhotoReply(lead, 'אין', photoQuestion), undefined);
});

test('later messages retain unavailable photo state and still receive a backend response', async () => {
  const lead = readyLead();
  lead.moveDetails.items[0].photoStatus = 'NOT_AVAILABLE';
  const result = await processCustomerMessageWithExtractor(lead, 'תודה', { extractor: () => ({}) });
  assert.equal(result.nextQuestion, null);
  assert.ok(result.responseText.length > 0);
  assert.doesNotMatch(result.responseText, /אפשר לצרף/);
});

test('a blocked unsupported item still receives a human-review response when no question is available', async () => {
  const lead = readyLead();
  lead.moveDetails.items = [createMoveItem('electric_piano')];
  const result = await processCustomerMessageWithExtractor(lead, 'תודה', { extractor: () => ({}) });
  assert.equal(result.nextQuestion, null);
  assert.equal(result.requirements.readyForPricing, false);
  assert.match(result.responseText, /לבדיקה ותמחור אצל בעל העסק/);
});


for (const [text, expected] of [
  ['היום', '2026-10-23'], ['מחר', '2026-10-24'], ['מחרתיים', '2026-10-25'],
  ['  מחר  ', '2026-10-24'], ['מחר.', '2026-10-24'],
]) {
  test(`active Hebrew date reply ${text} records and acknowledges the resolved date without extraction`, async () => {
    const lead = readyLead(null);
    const before = structuredClone(lead);
    let extractorCalls = 0;
    const result = await processCustomerMessageWithExtractor(lead, text, {
      lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate: '2026-10-23',
      extractor: () => { extractorCalls++; assert.fail('A clear active date reply must stay local'); },
    });
    assert.equal(extractorCalls, 0);
    assert.equal(result.extraction.moveDetails?.requestedDate, expected);
    assert.deepEqual(result.lead.moveDetails, { ...before.moveDetails, requestedDate: expected });
    assert.deepEqual(lead, before);
    assert.equal(result.lead.messages.at(-1)?.text, text);
    assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'item.photo', itemIndex: 0 }]);
    assert.ok(!result.requirements.missingRequired.some(ref => ref.id === 'requestedDate'));
    const [year, month, day] = expected.split('-');
    assert.equal(result.acknowledgement, `רשמתי את תאריך ההובלה המבוקש: ${day}/${month}/${year}.`);
    assert.equal(result.responseText, `${result.acknowledgement} ${result.nextQuestion?.text}`);
    assert.doesNotMatch(result.responseText, /באיזה תאריך|שוריין|נקבעה|אושר/u);
  });
}

for (const [value, referenceDate, expected] of [
  ['היום', '2026-12-31', '2026-12-31'],
  ['מחר', '2026-10-31', '2026-11-01'],
  ['מחר', '2026-12-31', '2027-01-01'],
  ['מחרתיים', '2026-12-31', '2027-01-02'],
  ['מחר', '2028-02-28', '2028-02-29'],
  ['מחר', '2028-02-29', '2028-03-01'],
  ['מחר', '2026-02-28', '2026-03-01'],
  ['מחרתיים', '2028-02-28', '2028-03-01'],
]) {
  test(`Hebrew relative date ${value} from ${referenceDate} crosses calendar boundaries correctly`, () => {
    assert.equal(normalizeRequestedDate(value, referenceDate), expected);
    assert.equal(convertAIExtraction(dateOutput(value), readyLead(null), { referenceDate }).moveDetails?.requestedDate, expected);
  });
}

test('relative replies without a reference date clarify locally and cannot fabricate a date', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  for (const value of ['היום', 'מחר', 'מחרתיים']) {
    assert.equal(normalizeRequestedDate(value), undefined);
    assert.deepEqual(convertAIExtraction(dateOutput(value), lead), {});
    const result = await processCustomerMessageWithExtractor(lead, value, {
      lastQuestion: evaluateRequirements(lead).nextQuestion!,
      extractor: () => assert.fail('Missing calendar context cannot be supplied by a provider'),
    });
    assert.deepEqual(result.lead.moveDetails, before.moveDetails);
    assert.match(result.responseText, /תאריך מלא.*יום\/חודש\/שנה/u);
    assert.ok(result.requirements.missingRequired.some(ref => ref.id === 'requestedDate'));
    assert.equal(result.requirements.readyForPricing, false);
  }
  assert.deepEqual(lead, before);
});

test('invalid reference dates for relative replies fail without changing the lead or invoking extraction', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  for (const referenceDate of ['', '2026-02-30', '23/10/2026']) {
    assert.throws(() => normalizeRequestedDate('מחר', referenceDate), RangeError);
    await assert.rejects(processCustomerMessageWithExtractor(lead, 'מחר', {
      lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate,
      extractor: () => assert.fail('An invalid application reference is not a provider task'),
    }), RangeError);
    assert.deepEqual(lead, before);
  }
});

for (const text of ['מחר או מחרתיים', 'לא מחר', 'מחר?', 'יום חמישי', 'בשבוע הבא']) {
  test(`unsupported or uncertain date-only reply ${text} asks for an actionable clarification locally`, async () => {
    const lead = readyLead(null);
    const before = structuredClone(lead);
    const question = evaluateRequirements(lead).nextQuestion!;
    const result = await processCustomerMessageWithExtractor(lead, text, {
      lastQuestion: question, referenceDate: '2026-10-23',
      extractor: () => assert.fail('This exact date-only reply supplies no other facts to extract'),
    });
    assert.deepEqual(result.extraction, {});
    assert.deepEqual(result.lead.moveDetails, before.moveDetails);
    assert.deepEqual(lead, before);
    assert.deepEqual(result.nextQuestion?.requirements, [{ id: 'requestedDate' }]);
    assert.ok(result.requirements.missingRequired.some(ref => ref.id === 'requestedDate'));
    assert.equal(result.requirements.readyForPricing, false);
    assert.match(result.responseText, /תאריך מלא.*יום\/חודש\/שנה/u);
    assert.doesNotMatch(result.responseText, /באיזה תאריך/u);
    assert.equal(result.acknowledgement, undefined);
  });
}

test('tomorrow as a promise to check is not the move date and keeps the requirement pending', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  const result = await processCustomerMessageWithExtractor(lead, 'מחר אבדוק ואעדכן', {
    lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate: '2026-10-23',
    extractor: () => assert.fail('This exact deferral has no other facts to extract'),
  });
  assert.deepEqual(result.lead.moveDetails, before.moveDetails);
  assert.deepEqual(lead, before);
  assert.equal(result.nextQuestion, null);
  assert.ok(result.requirements.missingRequired.some(ref => ref.id === 'requestedDate'));
  assert.equal(result.requirements.readyForPricing, false);
  assert.equal(result.responseText, 'אין בעיה, כשתדע אפשר לעדכן אותי.');
});

test('compound relative-date messages retain date, time and box evidence without inventing an incremental total', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  const output = dateOutput('מחר');
  output.requestedTime = { action: 'set', value: '10:00' };
  output.items = [{ type: 'box', quantity: keep(), sizeCategory: keep(),
    photoStatus: keep(), dimensionsAvailable: keep(),
    dimensions: { width: keep(), height: keep(), depth: keep() }, requiresDisassembly: keep(), requiresAssembly: keep() }];
  let providerCalls = 0;
  const result = await processCustomerMessageWithExtractor(lead, 'מחר ב-10 ויש עוד שני ארגזים', {
    lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate: '2026-10-23',
    extractor: createAIExtractor({ request: async () => {
      providerCalls++;
      return { status: 'completed', output: [], output_parsed: output };
    } }),
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(lead, before);
  assert.equal(result.lead.moveDetails.requestedDate, '2026-10-24');
  assert.equal(result.lead.moveDetails.requestedTime, '10:00');
  assert.deepEqual(result.extraction.moveDetails?.items, [{ type: 'box' }]);
  assert.equal(result.lead.moveDetails.items[1].quantity, 15, 'Incremental counts do not establish a new exact total');
  assert.deepEqual(result.lead.moveDetails.pickup, before.moveDetails.pickup);
  assert.deepEqual(result.lead.moveDetails.dropoff, before.moveDetails.dropoff);
  assert.match(result.responseText, /רשמתי.*24\/10\/2026/u);
  assert.doesNotMatch(result.responseText, /באיזה תאריך/u);
});

test('compound unresolved date replies preserve other facts and clarify the missing date', async () => {
  const lead = readyLead(null);
  const before = structuredClone(lead);
  const result = await processCustomerMessageWithExtractor(lead, 'יום חמישי, ויש 20 ארגזים', {
    lastQuestion: evaluateRequirements(lead).nextQuestion!, referenceDate: '2026-10-23',
    extractor: () => ({ moveDetails: { items: [{ type: 'box', quantity: 20 }] } }),
  });
  assert.equal(result.lead.moveDetails.requestedDate, null);
  assert.equal(result.lead.moveDetails.items[1].quantity, 20);
  assert.deepEqual(result.lead.moveDetails.pickup, before.moveDetails.pickup);
  assert.deepEqual(result.lead.moveDetails.dropoff, before.moveDetails.dropoff);
  assert.deepEqual(lead, before);
  assert.match(result.responseText, /תאריך מלא.*יום\/חודש\/שנה/u);
  assert.ok(result.requirements.missingRequired.some(ref => ref.id === 'requestedDate'));
});

test('relative date correction retains explicit correction validation and acknowledges the applied date', async () => {
  const lead = readyLead('2026-10-25');
  const before = structuredClone(lead);
  let providerCalls = 0;
  const badExtractor = createAIExtractor({ request: async () => {
    providerCalls++;
    return { status: 'completed', output: [], output_parsed: dateOutput('מחר') };
  } });
  await assert.rejects(processCustomerMessageWithExtractor(lead, 'מחר', {
    extractor: badExtractor, referenceDate: '2026-10-23',
    lastQuestion: { text: 'תאריך?', requirements: [{ id: 'requestedDate' }] },
  }), (error: unknown) => error instanceof AIExtractionError && error.code === 'INVALID_EXTRACTION');
  assert.equal(providerCalls, 1);
  assert.deepEqual(lead, before);
  const corrected = dateOutput('מחר');
  corrected.requestedDate = { action: 'correct', value: 'מחר' };
  const result = await processCustomerMessageWithExtractor(lead, 'בעצם צריך לשנות את התאריך למחר', {
    referenceDate: '2026-10-23',
    extractor: createAIExtractor({ request: async () => {
      providerCalls++;
      return { status: 'completed', output: [], output_parsed: corrected };
    } }),
  });
  assert.equal(providerCalls, 2);
  assert.equal(result.lead.moveDetails.requestedDate, '2026-10-24');
  assert.deepEqual(lead, before);
  assert.equal(result.acknowledgement, 'עדכנתי את תאריך ההובלה המבוקש: 24/10/2026.');
});

for (const [instant, localDate, tomorrow] of [
  ['2026-10-23T20:59:59Z', '2026-10-23', '2026-10-24'],
  ['2026-10-23T21:00:00Z', '2026-10-24', '2026-10-25'],
  ['2026-10-24T22:30:00Z', '2026-10-25', '2026-10-26'],
  ['2026-10-24T23:30:00Z', '2026-10-25', '2026-10-26'],
  ['2026-10-25T21:59:59Z', '2026-10-25', '2026-10-26'],
  ['2026-10-25T22:00:00Z', '2026-10-26', '2026-10-27'],
  ['2026-03-26T23:59:59Z', '2026-03-27', '2026-03-28'],
  ['2026-03-27T00:00:00Z', '2026-03-27', '2026-03-28'],
]) {
  test(`Jerusalem application date at ${instant} makes tomorrow ${tomorrow} across midnight and DST`, () => {
    const referenceDate = israelReferenceDate(new Date(instant));
    assert.equal(referenceDate, localDate);
    assert.equal(normalizeRequestedDate('מחר', referenceDate), tomorrow);
  });
}
