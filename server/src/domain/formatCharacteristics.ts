import type { ItemCharacteristics } from './furnitureTypes.js';

export function formatCharacteristics(data: ItemCharacteristics): string {
  const { bedType, doorCount, seatingCapacity, sofaShape, assemblyState } = data;
  return [
    data.color,
    bedType && { SINGLE: 'יחיד', DOUBLE: 'זוגית', CHILDREN: 'ילדים' }[bedType],
    doorCount && (doorCount === 1 ? 'דלת אחת' : doorCount + ' דלתות'),
    sofaShape && { CORNER: 'פינתית', STRAIGHT: 'ישרה', U_SHAPED: 'בצורת ח׳' }[sofaShape],
    seatingCapacity && (seatingCapacity === 1 ? 'מושב אחד' : seatingCapacity + ' מושבים'),
    assemblyState && (assemblyState === 'ASSEMBLED' ? 'במצב מורכב' : 'במצב מפורק'),
    ...(data.notes ?? []),
  ].filter(Boolean).join(' · ');
}
