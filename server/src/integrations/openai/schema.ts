import { z } from 'zod';
import { zodTextFormat } from 'openai/helpers/zod';
import { ITEM_TYPES } from '../../domain/itemTypes.js';

// Nested anyOf is supported by strict Structured Outputs. No dummy or null values.
function update<T extends z.ZodType>(value: T) {
  return z.union([
    z.object({ action: z.literal('keep') }).strict(),
    z.object({ action: z.enum(['set', 'correct']), value }).strict(),
  ]);
}

const location = z.object({
  city: update(z.string()),
  address: update(z.string()),
  floor: update(z.number()),
  elevator: update(z.boolean()),
}).strict();

// Wire shape is separate from domain validation (calendar dates, positive values, etc.).
export const AIExtractionSchema = z.object({
  items: z.array(z.object({
    type: z.enum(ITEM_TYPES),
    quantity: update(z.number()).describe('Explicit positive integer total, including approximate totals such as בערך 15, כ-15, משהו כמו 15. Unknown, incremental or ranged counts use keep.'),
    sizeCategory: update(z.enum(['SMALL', 'REGULAR', 'LARGE', 'FOUR_DOOR'])),
    photoStatus: update(z.literal('NOT_AVAILABLE')).describe('Explicit photo refusal/unavailability for this item. Never infer receipt or completion of photo review.'),
    dimensionsAvailable: update(z.boolean()).describe('Customer explicitly offers measurements now (true) or cannot supply them yet / will check later (false), for the identified item. Unknown uses keep. Never fabricate numeric dimensions.'),
    dimensions: z.object({
      width: update(z.number()), height: update(z.number()), depth: update(z.number()),
    }).strict(),
    requiresDisassembly: update(z.boolean()),
    requiresAssembly: update(z.boolean()),
  }).strict()).describe('All distinctly affirmed supported item types across the entire latest message. One entry per TYPE, not per message. Include refrigerator AND box when both are mentioned, even if quantity is unknown. Exclude negated or hypothetical items.'),
  pickup: location,
  dropoff: location,
  requestedDate: update(z.string()).describe('Copy the customer date token verbatim: YYYY-MM-DD, DD/MM, DD/MM/YYYY, DD.MM, or DD.MM.YYYY; also היום, מחר, מחרתיים only when clearly affirmed as the move date and an explicit referenceDate is supplied. Keep negated, alternative or unsupported expressions unresolved. Application code normalizes the token using the explicit reference date; never calculate a relative date yourself.'),
  requestedTime: update(z.string()),
  specialAccessNotes: update(z.string()),
}).strict();

export type AIExtraction = z.infer<typeof AIExtractionSchema>;
export type FieldUpdate<T> = { action: 'keep' } | { action: 'set' | 'correct'; value: T };
export const extractionTextFormat = zodTextFormat(AIExtractionSchema, 'moving_extraction');
