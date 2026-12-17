import { identifyConversationEvents } from './conversationEvents.js';
import { targetedReply, type Reply } from './targetedReply.js';
import { observeTurn, protectUncertainty, type TurnSignals } from './turnSignals.js';
import { planTurn, updateInclusions } from './turnPolicy.js';
import { buildConversationResponse, handoffText, type ConversationResponse } from './buildConversationResponse.js';
import { randomUUID } from 'node:crypto';
import type { Lead } from '../lead.js';
import { extractMessage } from '../extraction/extractMessage.js';
import { mergeExtraction } from '../extraction/mergeExtraction.js';
import type { ExtractionResult, ItemPatch } from '../extraction/types.js';
import { evaluateRequirements, updateLeadReadiness } from '../requirements/evaluateRequirements.js';
import type { NextQuestion, RequirementContext, RequirementEvaluation } from '../requirements/types.js';

export interface ProcessCustomerMessageResult extends ConversationResponse {
  lead: Lead;
  extraction: ExtractionResult;
  unappliedItems: ItemPatch[];
  requirements: RequirementEvaluation;
  nextQuestion: NextQuestion | null;
}

export function processCustomerMessage(
  lead: Lead, text: string, context: RequirementContext = {},
): ProcessCustomerMessageResult {
  const extraction = extractMessage(text);
  return applyCustomerExtraction(structuredClone(lead), text, { extraction }, context, observeTurn(text));
}

// Shared orchestration for synchronous and asynchronous extractors.
function applyCustomerExtraction(
  lead: Lead, text: string, reply: Reply, context: RequirementContext, signals: TurnSignals, lastQuestion?: NextQuestion,
): ProcessCustomerMessageResult {
  const extraction = protectUncertainty(lead, reply.extraction, signals);
  const merged = mergeExtraction(lead, extraction);
  if (reply.unavailablePhoto !== undefined) merged.lead.moveDetails.items[reply.unavailablePhoto].photoStatus = 'NOT_AVAILABLE';
  const inventory = updateInclusions(merged.lead, signals, reply);
  const timestamp = new Date().toISOString();
  const withMessage: Lead = {
    ...merged.lead,
    updatedAt: timestamp,
    messages: [...merged.lead.messages, { id: randomUUID(), sender: 'CUSTOMER', text, timestamp }],
  };
  const updatedLead = updateLeadReadiness(withMessage, context);
  const requirements = evaluateRequirements(updatedLead, context);
  if (signals.human) {
    updatedLead.status = 'HUMAN_HANDOFF';
    if (updatedLead.conversation) delete updatedLead.conversation.followUp;
    requirements.nextQuestion = null;
    return { lead: updatedLead, extraction, unappliedItems: merged.unappliedItems,
      requirements, nextQuestion: null, responseText: handoffText };
  }
  const events = identifyConversationEvents(lead, updatedLead, text, requirements, lastQuestion);
  const guidance = planTurn(updatedLead, requirements, lastQuestion, events, reply, signals, text);
  const acknowledgement = [guidance, inventory].filter(Boolean).join(' ') || undefined;
  return {
    lead: updatedLead, extraction, unappliedItems: merged.unappliedItems,
    requirements, nextQuestion: requirements.nextQuestion,
    ...buildConversationResponse(updatedLead, requirements, acknowledgement, lead, events),
  };
}

export interface MessageExtractionInput {
  lead: Lead;
  text: string;
  // The question actually presented to the customer, not a newly computed question.
  lastQuestion?: NextQuestion;
  // Local YYYY-MM-DD calendar date, supplied explicitly by the application.
  referenceDate?: string;
}

export type MessageExtractor = (input: MessageExtractionInput) => ExtractionResult | Promise<ExtractionResult>;

export async function processCustomerMessageWithExtractor(
  lead: Lead, text: string,
  options: { extractor: MessageExtractor; lastQuestion?: NextQuestion; referenceDate?: string; requirementsContext?: RequirementContext },
): Promise<ProcessCustomerMessageResult> {
  // Snapshot before awaiting; an extractor cannot mutate the caller's lead or merge target.
  const snapshot = structuredClone(lead);
  const context = structuredClone(options.requirementsContext ?? {});
  const lastQuestion = structuredClone(options.lastQuestion);
  const signals = observeTurn(text);
  const local = signals.standalone ? { extraction: {} } : targetedReply(snapshot, text, lastQuestion, options.referenceDate);
  const reply = local ?? { extraction: await options.extractor({
    lead: structuredClone(snapshot), text, referenceDate: options.referenceDate, lastQuestion: structuredClone(lastQuestion),
  }) };
  return applyCustomerExtraction(snapshot, text, reply, context, signals, lastQuestion);
}
