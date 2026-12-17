# Hebrew conversation intents

The fact extractor and the conversation planner have different responsibilities. A single structured response can provide both validated move facts and intent proposals. No separate classifier, second provider call or retry is needed. The server decides what can change.

## Processing a turn

1. `targetedReply.ts` accepts a narrow reply only when the current question matches. Compound answers still go through extraction, including corrections.
2. The strict extraction schema accepts up to 12 proposals. Each includes a kind, a typed item target where applicable, and a literal span of up to 96 characters from the current message. A new field, duplicate proposal for one kind and target, or invented span fails validation. Pending item types are supplied separately from inventory. Prices, actions, contacts, reply wording and workflow status are outside this schema.
3. `intentEvidence.ts` locates exact evidence in the original message before whitespace normalization. A protective proposal that crosses punctuation can follow a unique named item. Confirmation and withdrawal still require clear local evidence. `intents.ts` combines those proposals with the wording of each clause.
4. `turnSignals.ts` and `deferral.ts` guard changes before merge. A service inquiry cannot order assembly. A promise to check tomorrow cannot supply the moving date. Only specific single-purpose replies can skip extraction.
5. `inventory.ts` holds tentative additions outside the inventory. Reconsidering a confirmed item preserves its facts and blocks pricing until resolved. Removing a confirmed type requires a separate confirmation of the entire quantity. A bare affirmative cannot resolve an unidentified target. Duplicate rows of the same type need clarification or manual review. A confirmed cancellation request routes to manual review and cannot reverse an accepted sale automatically.
6. `furniture.ts` matches local descriptors to unambiguous subjects. Bounded characteristics survive as review evidence, including on undecided furniture. A door count never supplies a unit count. Unlabelled measurements stay descriptive. The existing dimensions, refrigerator size bands and service flags retain their separate meanings. Sofa transport remains manual. Characteristics participate in quote and pricing fingerprints. No tariff consumes the new fields.
7. `turnPolicy.ts` skips deferred questions by requirement and item index. The underlying requirements stay missing until answered. The planner summarizes outstanding fields when it runs out of questions and allows explicit resumption. `buildConversationResponse.ts` compares applied state changes to acknowledge corrections and additions together.
8. Specific service and callback topics appear in the temporary owner views. They have no delivery mechanism. A callback allows continued collection. A direct request for a person stops automated collection. Only the existing owner workflow can approve a price.

While a consequential change awaits confirmation, quote acceptance and new approval are blocked. A previous quote button cannot answer a new question. A changed scope requires new review. Accepted scope and amounts remain historical evidence.

## Offline regression protocol

Use the repository commands `npm test`, `npm run eval`, `npm run typecheck` and `npm run build`. The relevant suites include the following.

- `client/tests/hebrewIntents.test.tsx` recreates the 17 combinations of initial fact coverage, follow-up content and supplied fact updates using new Hebrew wording and empty intent lists. It renders the actual customer and owner components.
- `server/tests/intents.test.ts` covers compound requests, conservative reference resolution, negation, uncertainty and unsupported services.
- `server/tests/intentQuote.test.ts` covers pricing and approval isolation, stale buttons, prior acceptances, cancellation and additional conditions.
- `server/tests/aiExtraction.test.ts` exercises proposals through the SDK fixture and validation boundary.
- `server/tests/uncertainty.test.ts`, `deferral.test.ts`, `furniture.test.ts` and `conversationContext.test.ts` cover punctuation, deferred requirements, item characteristics, mixed requests, inaccurate patches and commercial state transitions. The client suite also checks an imperfect structured response in both owner layouts.

The three conversations and all eight turns from the subsequent independent evaluation of `acdda23` informed this work. They now count as regressions. Replaying the unchanged six recorded proposals and two contextual answers isolates server and rendering changes. It cannot measure the revised extraction instructions. Keep those recordings separate from the synthetic development tests.

The original input texts and archived results stay outside the product worktree. The washing-machine and possible-screen scenario, its separate requests, their combination and all 17 replay variants informed development. Treat them as regressions. The reworded cases test transfer within that scenario, not independent live language quality. The two other original scenarios were visible during preparation. A future blind evaluation needs newly authored messages.

Offline evidence compares fixed inputs, validated patches, application state and rendered text. It cannot establish provider accuracy or billing. A later live trial needs a runner pinned to the new commit and schema, a verified active local credential, a fresh isolated permit and the separately authorized cumulative allowance. Never reuse a prior trial journal or treat the baseline launcher as a test of this version.
