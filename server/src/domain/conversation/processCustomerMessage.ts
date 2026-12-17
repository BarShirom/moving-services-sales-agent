import { identifyConversationEvents } from './conversationEvents.js';
import { targetedReply, type Reply } from './targetedReply.js';
import { answerQuestion, observeTurn, protectUncertainty, type TurnSignals } from './turnSignals.js';
import { updateInventory } from './inventory.js';
import { planTurn } from './turnPolicy.js';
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
  // The merge copies move facts. Keep dialogue memory independent for before/after comparisons.
  if (lead.conversation) merged.lead.conversation = structuredClone(lead.conversation);
  if (reply.unavailablePhoto !== undefined) merged.lead.moveDetails.items[reply.unavailablePhoto].photoStatus = 'NOT_AVAILABLE';
  const inventory = updateInventory(lead, merged.lead, signals, reply);
  const timestamp = new Date().toISOString();
  const withMessage: Lead = {
    ...merged.lead,
    updatedAt: timestamp,
    messages: [...merged.lead.messages, { id: randomUUID(), sender: 'CUSTOMER', text, timestamp }],
  };
  const updatedLead = updateLeadReadiness(withMessage, context);
  const requirements = evaluateRequirements(updatedLead, context);
  const confirmedHandoff = reply.changeAnswer && lead.conversation?.pendingChange?.kind === 'human';
  if (signals.human || confirmedHandoff || updatedLead.conversation?.cancellationRequested) {
    updatedLead.status = 'HUMAN_HANDOFF';
    if (updatedLead.conversation) delete updatedLead.conversation.followUp;
    requirements.nextQuestion = null;
    const acknowledgement = [inventory, answerQuestion(signals)].filter(Boolean).join(' ') || undefined;
    return { lead: updatedLead, extraction, unappliedItems: merged.unappliedItems, acknowledgement,
      requirements, nextQuestion: null, responseText: [acknowledgement, handoffText].filter(Boolean).join(' ') };
  }
  // Compare like rows when a confirmed removal shifts inventory indices.
  const before = reply.changeAnswer && lead.conversation?.pendingChange?.kind === 'remove'
    ? { ...lead, moveDetails: { ...lead.moveDetails, items: updatedLead.moveDetails.items } } : lead;
  const events = identifyConversationEvents(before, updatedLead, text, requirements, lastQuestion);
  const guidance = planTurn(updatedLead, requirements, lastQuestion, events, reply, signals, text);
  const acknowledgement = [inventory, guidance].filter(Boolean).join(' ') || undefined;
  return {
    lead: updatedLead, extraction, unappliedItems: merged.unappliedItems,
    requirements, nextQuestion: requirements.nextQuestion,
    ...buildConversationResponse(updatedLead, requirements, acknowledgement, before, events),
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
  const combined = reply.extraction.intents?.length ? observeTurn(text, reply.extraction.intents) : signals;
  return applyCustomerExtraction(snapshot, text, reply, context, combined, lastQuestion);
}
