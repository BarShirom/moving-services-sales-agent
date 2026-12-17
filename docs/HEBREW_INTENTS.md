# Hebrew conversation intents

The fact extractor and the conversation planner have different responsibilities. A single structured response can provide both validated move facts and intent proposals. No separate classifier, second provider call or retry is needed. The server decides what can change.

## Processing a turn

1. `targetedReply.ts` accepts a narrow reply only when the current question matches. Compound answers still go through extraction, including corrections.
2. The strict extraction schema accepts up to 12 proposals. Each includes a kind, a typed item target where applicable, and a literal span of up to 96 characters from the current message. A new field, duplicate proposal for one kind and target, or invented span fails validation. Pending item types are supplied separately from inventory. Prices, actions, contacts, reply wording and workflow status are outside this schema.
3. `intents.ts` combines proposals and Hebrew clause cues. Only unambiguous evidence within a clause is used. Rules distinguish a service inquiry from transport, a named item from an ambiguous pronoun, and a decision from a hypothetical. A short evidence span can still be semantically wrong. The server never uses that span as a customer reply.
4. `turnSignals.ts` protects uncertain and excluded items before merging. Corrections still pass the existing fact validation. A correction acknowledgment requires an actual state difference.
5. `inventory.ts` and `turnPolicy.ts` keep undecided items outside the priceable inventory. An explicit exclusion can resolve a tentative item. Removing a confirmed type requires a separate answer confirming removal of its entire quantity. A bare affirmative cannot resolve an unidentified target. Duplicate rows of the same type need clarification or manual review. A confirmed request to cancel routes to manual review and cannot reverse an accepted sale automatically.
6. Callback and additional service requests appear in the temporary owner views. They have no delivery mechanism. A callback allows continued collection. A direct request for a person stops automated collection. Deferred facts remain missing. Only the existing owner workflow can approve a price.

While a consequential change awaits confirmation, quote acceptance and new approval are blocked. A previous quote button cannot answer a new question. A changed scope requires new review. Accepted scope and amounts remain historical evidence.

## Offline regression protocol

Use the repository commands `npm test`, `npm run eval`, `npm run typecheck` and `npm run build`. The relevant suites include the following.

- `client/tests/hebrewIntents.test.tsx` recreates the 17 combinations of initial fact coverage, follow-up content and supplied fact updates using new Hebrew wording and empty intent lists. It renders the actual customer and owner components.
- `server/tests/intents.test.ts` covers compound requests, conservative reference resolution, negation, uncertainty and unsupported services.
- `server/tests/intentQuote.test.ts` covers pricing and approval isolation, stale buttons, prior acceptances, cancellation and additional conditions.
- `server/tests/aiExtraction.test.ts` exercises proposals through the SDK fixture and validation boundary.

The original input texts and archived results stay outside the product worktree. The washing-machine and possible-screen scenario, its separate requests, their combination and all 17 replay variants informed development. Treat them as regressions. The reworded cases test transfer within that scenario, not independent live language quality. The two other original scenarios were visible during preparation. A future blind evaluation needs newly authored messages.

Offline evidence compares fixed inputs, validated patches, application state and rendered text. It cannot establish provider accuracy or billing. A later live trial needs a runner pinned to the new commit and schema, a verified active local credential, a fresh isolated permit and the separately authorized cumulative allowance. Never reuse a prior trial journal or treat the baseline launcher as a test of this version.
