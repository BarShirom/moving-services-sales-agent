import { z } from 'zod';

export const itemColorSchema = z.enum([
  'לבן', 'לבנה', 'חום', 'חומה', 'שחור', 'שחורה', 'אפור', 'אפורה',
  'אדום', 'אדומה', 'כחול', 'כחולה', 'ירוק', 'ירוקה', 'צהוב', 'צהובה',
  'ורוד', 'ורודה', 'סגול', 'סגולה', 'כתום', 'כתומה',
]);

// Customer-described properties for review. They are not size bands or service orders.
export const itemCharacteristicsSchema = z.strictObject({
  color: itemColorSchema.optional(),
  bedType: z.enum(['SINGLE', 'DOUBLE', 'CHILDREN']).optional(),
  doorCount: z.number().int().min(1).max(20).optional(),
  sofaShape: z.enum(['CORNER', 'STRAIGHT', 'U_SHAPED']).optional(),
  seatingCapacity: z.number().int().min(1).max(20).optional(),
  assemblyState: z.enum(['ASSEMBLED', 'DISASSEMBLED']).optional(),
  notes: z.array(z.string().trim().min(1).max(64)).min(1).max(4).optional(),
});
export type ItemCharacteristics = z.infer<typeof itemCharacteristicsSchema>;
