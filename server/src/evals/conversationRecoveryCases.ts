import { createLead } from '../domain/createLead.js';
import { createMoveItem } from '../domain/createMoveItem.js';
import type { ExtractionResult } from '../domain/extraction/types.js';
import type { RequirementId } from '../domain/requirements/types.js';
import { offlineFixtures } from './conversationFixtures.js';

export interface RecoveryTurn {
  reply: string;
  // Hand-authored extraction, independent of the expected postconditions. Omitted means {}.
  patch?: ExtractionResult['moveDetails'];
  expect: Record<string, string | number | boolean | null>;
  next: RequirementId | RequirementId[] | 'deferred' | 'done';
  confirmMedium?: boolean;
  television?: boolean;
}

interface Episode {
  id: string;
  family: 'fridge' | 'measurements' | 'paired-cities';
  source: 'anonymized-reconstruction' | 'synthetic' | 'adapted-conv-020-007';
  split: 'development' | 'held-out';
  seed: () => ReturnType<typeof createLead>;
  turns: RecoveryTurn[];
}

// The seed and the output of each turn supply the known facts and the actual preceding
// question for the next turn. All known facts except explicitly corrected paths must persist.
function readyForSize() {
  const lead = createLead();
  lead.moveDetails = {
    ...lead.moveDetails, requestedDate: '2027-01-05',
    pickup: { city: 'תל אביב', address: 'רחוב דוגמה א 11', floor: 3, elevator: false },
    dropoff: { city: 'תל אביב', address: 'רחוב דוגמה ב 22', floor: 4, elevator: true },
    items: [createMoveItem('refrigerator'), { ...createMoveItem('box'), quantity: 10 }],
  };
  return lead;
}

function sizeCase(id: string, reply: string, confirmation: boolean, followup: RecoveryTurn): Episode {
  return {
    id, family: 'fridge', source: 'synthetic', split: 'development', seed: readyForSize,
    turns: [
      { reply, expect: { 'items.0.sizeCategory': null }, next: 'item.size', confirmMedium: confirmation },
      followup,
    ],
  };
}

export const recoveryEpisodes: Episode[] = [
  {
    id: 'reconstruction', family: 'fridge', source: 'anonymized-reconstruction', split: 'development', seed: createLead,
    turns: [
      {
        reply: 'היי, צריך העברה מרחוב דוגמה א 11 לרחוב דוגמה ב 22. מכונת כביסה, מקרר, טלוויה ועשרה ארגזים',
        patch: {
          pickup: { address: 'רחוב דוגמה א 11' }, dropoff: { address: 'רחוב דוגמה ב 22' },
          items: [{ type: 'washing_machine' }, { type: 'refrigerator' }, { type: 'box', quantity: 10 }],
        },
        expect: {
          'pickup.address': 'רחוב דוגמה א 11', 'dropoff.address': 'רחוב דוגמה ב 22',
          'items.length': 3, 'items.0.type': 'washing_machine', 'items.1.type': 'refrigerator', 'items.2.type': 'box', 'items.2.quantity': 10,
        }, next: ['pickup.city', 'pickup.floor'], television: true,
      },
      {
        reply: 'תל אביב קומה 3', patch: { pickup: { city: 'תל אביב', floor: 3 } },
        expect: { 'pickup.city': 'תל אביב', 'pickup.floor': 3, 'dropoff.city': null, 'dropoff.floor': null }, next: 'pickup.elevator',
      },
      { reply: 'לא', patch: { pickup: { elevator: false } }, expect: { 'pickup.elevator': false }, next: ['dropoff.city', 'dropoff.floor'] },
      {
        reply: 'בתל אביב בקומה 4 עם מעלית', patch: { dropoff: { city: 'תל אביב', floor: 4, elevator: true } },
        expect: { 'dropoff.city': 'תל אביב', 'dropoff.floor': 4, 'dropoff.elevator': true }, next: 'requestedDate',
      },
      { reply: '05/01', expect: { requestedDate: '2027-01-05' }, next: 'item.size' },
      { reply: 'בינוני', expect: { 'items.1.sizeCategory': null }, next: 'item.size', confirmMedium: true },
      { reply: 'כן', expect: { 'items.1.sizeCategory': 'REGULAR' }, next: 'item.photo' },
    ],
  },
  sizeCase('explicit-regular', 'גודל בינוני', true,
    { reply: 'רגיל', expect: { 'items.0.sizeCategory': 'REGULAR' }, next: 'item.photo' }),
  sizeCase('different-size', 'בינוני', true,
    { reply: '4 דלתות', expect: { 'items.0.sizeCategory': 'FOUR_DOOR' }, next: 'item.photo' }),
  sizeCase('still-unclear', 'בינוני', true,
    { reply: 'גודל בינוני', expect: { 'items.0.sizeCategory': null }, next: 'deferred' }),
  sizeCase('negated-size', 'לא בינוני', false,
    { reply: 'קטן', expect: { 'items.0.sizeCategory': 'SMALL' }, next: 'item.photo' }),
  sizeCase('compound-correction', 'אולי בינוני או גדול', false, {
    reply: 'מקרר רגיל, ואגב טעיתי, באיסוף קומה 2',
    patch: { items: [{ type: 'refrigerator', sizeCategory: 'REGULAR' }], pickup: { floor: 2 } },
    expect: { 'items.0.sizeCategory': 'REGULAR', 'pickup.floor': 2 }, next: 'item.photo',
  }),
  {
    id: 'second-tv', family: 'fridge', source: 'synthetic', split: 'development', seed: createLead,
    turns: [
      { reply: 'צריך להעביר מקרר וטלוויזיה', patch: { items: [{ type: 'refrigerator' }] },
        expect: { 'items.length': 1, 'items.0.type': 'refrigerator', 'items.0.sizeCategory': null }, next: ['pickup.city', 'pickup.address'], television: true },
      { reply: 'האיסוף בחולון ברחוב דוגמה ד 8', patch: { pickup: { city: 'חולון', address: 'רחוב דוגמה ד 8' } },
        expect: { 'pickup.city': 'חולון', 'pickup.address': 'רחוב דוגמה ד 8' }, next: ['pickup.floor', 'pickup.elevator'] },
    ],
  },
  {
    id: 'photo-to-measurements', family: 'measurements', source: 'adapted-conv-020-007', split: 'development',
    seed: () => {
      const lead = readyForSize();
      lead.moveDetails.items[0].sizeCategory = 'REGULAR';
      return lead;
    },
    turns: [
      { reply: offlineFixtures['conv-020'].message, patch: offlineFixtures['conv-020'].extraction!.moveDetails,
        expect: { 'items.0.photoStatus': 'NOT_AVAILABLE', 'items.0.dimensionsAvailable': true }, next: ['item.width', 'item.height', 'item.depth'] },
      { reply: offlineFixtures['conv-007'].message, patch: offlineFixtures['conv-007'].extraction!.moveDetails,
        expect: { 'items.0.dimensions.height': 180, 'items.0.dimensions.width': 70, 'items.0.dimensions.depth': 68 }, next: 'done' },
    ],
  },
  // Keep both versions of the simultaneous city correction + other-endpoint city answer together.
  ...['פורקים בבת ים, בעצם האיסוף בחולון', 'מתקן, אוספים בחולון ופורקים בבת ים'].map((reply, index): Episode => ({
    id: 'two-cities-' + index, family: 'paired-cities', source: 'synthetic', split: 'held-out',
    seed: () => {
      const lead = readyForSize();
      lead.moveDetails.dropoff = { ...lead.moveDetails.dropoff, city: null, floor: null };
      lead.moveDetails.requestedDate = null;
      return lead;
    },
    turns: [
      { reply, patch: { pickup: { city: 'חולון' }, dropoff: { city: 'בת ים' } },
        expect: { 'pickup.city': 'חולון', 'dropoff.city': 'בת ים', 'dropoff.floor': null }, next: 'dropoff.floor' },
      { reply: index ? 'פורקים בחמישית' : 'פריקה קומה 5', patch: { dropoff: { floor: 5 } },
        expect: { 'dropoff.floor': 5 }, next: 'requestedDate' },
    ],
  })),
];
