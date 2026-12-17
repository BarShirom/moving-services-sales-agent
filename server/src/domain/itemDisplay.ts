import type { MoveItem } from './lead.js';
import type { PossibleItem } from './conversation/targetedReply.js';

export const names: Record<PossibleItem, string> = {
  television: 'הטלוויזיה', wardrobe: 'הארון', refrigerator: 'המקרר', washing_machine: 'מכונת הכביסה',
  box: 'הארגזים', bed: 'המיטה', dresser: 'השידה', sofa: 'הספה', chair: 'הכיסא', table: 'השולחן',
};
export const plural: Record<PossibleItem, string> = {
  television: 'טלוויזיות', wardrobe: 'ארונות', refrigerator: 'מקררים', washing_machine: 'מכונות כביסה',
  box: 'ארגזים', bed: 'מיטות', dresser: 'שידות', sofa: 'ספות', chair: 'כיסאות', table: 'שולחנות',
};
export const singular: Record<PossibleItem, string> = {
  television: 'טלוויזיה', wardrobe: 'ארון', refrigerator: 'מקרר', washing_machine: 'מכונת כביסה',
  box: 'ארגז', bed: 'מיטה', dresser: 'שידה', sofa: 'ספה', chair: 'כיסא', table: 'שולחן',
};
export const feminine = (type: PossibleItem) => ['bed', 'dresser', 'washing_machine', 'sofa', 'television'].includes(type);

const sizes: Record<string, string> = { SMALL: 'קטן', REGULAR: 'רגיל', LARGE: 'גדול', FOUR_DOOR: 'ארבע דלתות' };

// Only controlled attributes can become choices or targets in a removal question.
export function distinguishingLabel(row: MoveItem): string {
  const details = row.characteristics;
  const color = details?.color && 'ה' + details.color;
  const bed = details?.bedType && { DOUBLE: 'הזוגית', SINGLE: 'מיטת היחיד', CHILDREN: 'מיטת הילדים' }[details.bedType];
  const doors = details?.doorCount && ('עם ' + (details.doorCount === 1 ? 'דלת אחת' : details.doorCount + ' דלתות'));
  const size = row.sizeCategory === 'FOUR_DOOR' ? 'עם 4 דלתות' : row.sizeCategory && sizes[row.sizeCategory] && 'ה' + sizes[row.sizeCategory];
  return [bed, size, color, row.sizeCategory !== 'FOUR_DOOR' && doors].filter(Boolean).join(' ');
}

export function definiteItem(row: MoveItem, fallback: string): string {
  if (!row.type || !Object.hasOwn(names, row.type)) return fallback;
  const label = distinguishingLabel(row);
  if (label.startsWith('מיטת ')) return label;
  return [names[row.type as PossibleItem], label].filter(Boolean).join(' ');
}
