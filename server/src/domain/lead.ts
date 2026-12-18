import type { ConversationState } from './conversation/turnPolicy.js';
import type { ItemCharacteristics } from './furnitureTypes.js';

export type LeadStatus =
  | 'COLLECTING_INFORMATION'
  | 'READY_FOR_PRICING'
  | 'AWAITING_REVIEW'
  | 'QUOTE_SENT'
  | 'WON'
  | 'LOST'
  | 'HUMAN_HANDOFF';

export type MessageSender = 'CUSTOMER' | 'AGENT' | 'HUMAN';

// Dimensions are in centimeters. Each measurement can be collected separately.
export interface Dimensions {
  width: number | null;
  height: number | null;
  depth: number | null;
}

export interface MoveItem {
  // Extraction recognizes ItemType identifiers; unknown types remain available for manual review.
  type: string | null;
  quantity: number | null;
  // A structured, accepted size classification; free-text description is not assessed here.
  sizeCategory: string | null;
  photoStatus: 'REQUIRED' | 'RECEIVED' | 'NOT_APPLICABLE' | 'NOT_AVAILABLE';
  description: string | null;
  characteristics?: ItemCharacteristics;
  dimensions: Dimensions;
  // null: availability unknown; false: explicitly unavailable now; true: can supply.
  // Actual known values live in dimensions; availability never satisfies a requirement.
  dimensionsAvailable: boolean | null;
  requiresDisassembly: boolean | null;
  requiresAssembly: boolean | null;
}

export interface Location {
  city: string | null;
  address: string | null;
  floor: number | null;
  elevator: boolean | null;
}

export interface MoveDetails {
  // An empty array means no items have been recorded yet.
  items: MoveItem[];
  pickup: Location;
  dropoff: Location;
  // Requested local calendar date (YYYY-MM-DD) and time (HH:mm), not UTC instants.
  requestedDate: string | null;
  requestedTime: string | null;
  specialAccessNotes: string | null;
}

export interface Message {
  id: string;
  sender: MessageSender;
  text: string;
  // ISO 8601 UTC timestamp.
  timestamp: string;
}

export interface Lead {
  id: string;
  // Collection context only. Never a pricing input or a quote authorization.
  conversation?: ConversationState;
  status: LeadStatus;
  moveDetails: MoveDetails;
  messages: Message[];
  // ISO 8601 UTC timestamps.
  createdAt: string;
  updatedAt: string;
}
