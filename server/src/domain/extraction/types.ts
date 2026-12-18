import type { Lead } from '../lead.js';
import type { ItemType } from '../itemTypes.js';

// Supported for extraction; transport pricing support is a separate policy.
export type SupportedItemType = ItemType;
export type RefrigeratorSize = 'SMALL' | 'REGULAR' | 'LARGE' | 'FOUR_DOOR';

// Proposals about the latest customer turn. Inventory, workflow and pricing remain
// application decisions. An intent can refer to an item without a supported tariff.
export interface ConversationIntent {
  kind: 'add' | 'remove' | 'correct' | 'possible' | 'confirm' | 'exclude'
    | 'callback' | 'human' | 'service' | 'price' | 'defer' | 'cancel';
  item: SupportedItemType | 'television' | null;
  evidence: string;
}

// Omitted properties mean no update. Null is never an extracted value.
export interface LocationPatch {
  city?: string;
  address?: string;
  floor?: number;
  elevator?: boolean;
}

export interface ItemPatch {
  type: SupportedItemType;
  quantity?: number;
  sizeCategory?: RefrigeratorSize;
  dimensions?: { width?: number; height?: number; depth?: number };
  dimensionsAvailable?: boolean;
  photoStatus?: 'NOT_AVAILABLE';
  requiresDisassembly?: boolean;
  requiresAssembly?: boolean;
}

export interface ExtractionResult {
  intents?: ConversationIntent[];
  moveDetails?: {
    items?: ItemPatch[];
    pickup?: LocationPatch;
    dropoff?: LocationPatch;
    requestedDate?: string;
    requestedTime?: string;
    specialAccessNotes?: string;
  };
}

export interface MergeResult {
  lead: Lead;
  // Multiple existing items of this type make the update ambiguous.
  unappliedItems: ItemPatch[];
}
