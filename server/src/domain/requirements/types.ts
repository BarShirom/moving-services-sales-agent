export type RequirementId =
  | 'items'
  | 'item.inclusion'
  | `${'pickup' | 'dropoff'}.${'city' | 'address' | 'houseNumber' | 'floor' | 'elevator'}`
  | 'requestedDate'
  | 'specialAccessNotes'
  | `item.${'type' | 'support' | 'quantity' | 'size' | 'width' | 'height' | 'depth' | 'disassembly' | 'assembly' | 'photo'}`;

export interface RequirementResult {
  id: RequirementId;
  // Index in the evaluated items array, not a persistent item identity.
  itemIndex?: number;
  stage: 'PRICING' | 'REVIEW';
  status: 'MISSING' | 'SATISFIED' | 'NOT_APPLICABLE';
  // Missing information explicitly unavailable now; never a satisfied requirement.
  availability?: 'TEMPORARILY_UNAVAILABLE';
  conditional: boolean;
  question: string | null;
}

export interface ItemRequirementContext {
  quantityRequired?: boolean;
  dimensionsRequired?: boolean;
  disassemblyRelevant?: boolean;
  assemblyRelevant?: boolean;
}

export interface RequirementContext {
  items?: Partial<Record<number, ItemRequirementContext>>;
  specialAccessDetailsRequired?: boolean;
}

export interface NextQuestion {
  text: string;
  // Identifies this instance of a removal, cancellation or handoff question.
  confirmationId?: string;
  requirements: Pick<RequirementResult, 'id' | 'itemIndex'>[];
}

export interface RequirementEvaluation {
  requirements: RequirementResult[];
  missingRequired: RequirementResult[];
  pendingReview: RequirementResult[];
  readyForPricing: boolean;
  nextQuestion: NextQuestion | null;
}
