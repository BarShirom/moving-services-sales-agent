# Moving Services Sales Agent evaluation datasets

These public fixtures evaluate conversation behavior and provisional deterministic pricing.
They are evaluation data, not model-training data. Eval Runner v0.1 executes offline workflow
checks and runs Pricing Engine v0.1 on validated structured inputs. No live model call is included.
Passing dataset validation proves structural validity, not conversation behavior or pricing
accuracy; the separate runner reports which supported behavioral assertions pass or fail.

## Files and privacy boundary

- conversation-cases.json: 34 synthetic/anonymized Hebrew conversation cases.
- pricing-cases.json: six job-level examples: three closed jobs and three historical estimates; no confirmed quoted-only cases.
- [pricing-evidence.json](pricing-evidence.json): 29 linked job, historical reference and engineering
  records, graded 3 STRONG, 10 MEDIUM and 16 WEAK. It does not replace the six pricing eval inputs.
- [pricing-tariff-readiness.json](pricing-tariff-readiness.json): 23 category decisions: 10 PROVISIONAL,
  5 INSUFFICIENT_EVIDENCE, 8 MANUAL_REVIEW_ONLY and none READY.
- [PRICING_EVIDENCE.md](PRICING_EVIDENCE.md): readable evidence matrix, current-rule audit,
  unresolved historical claims and the future owner learning loop.
- ../private/: local source material only; the entire data/private/ directory is Git-ignored.
  Git does not retain empty directories. Create it locally if needed after a fresh clone.

Production/customer data must be anonymized BEFORE it enters committed evals. Public committed
evals must never contain raw private customer data: no real customer names, phone numbers,
email addresses, personally identifying notes, raw WhatsApp exports, or unnecessary exact
customer addresses. Never copy an export into this directory for later cleanup.

The conversation streets explicitly use synthetic "רחוב דוגמה" labels. Cities are contextual
municipalities, not customer identities. Conversation dates are fixed synthetic references.
Pricing examples omit customer identities, contact details, cities, street addresses and dates.
Their supplied item counts, access conditions, staffing, prices and outcomes are preserved.

Before adding a fixture, manually inspect every field, including descriptions, notes and
expected responses. Preserve the business behavior while replacing identifying facts with
synthetic equivalents. The privacy checks catch obvious phones, emails and chat-export metadata;
they cannot prove anonymity or reliably identify real names or addresses. Git ignore is an
accident-prevention measure, not access control, and cannot remove previously tracked files.

## Conversation format

The file is a JSON array. IDs are stable and unique within this dataset. Required fields:

- id: lowercase letters, digits and hyphens, beginning with a letter.
- scenario: a descriptive scenario tag.
- customerMessage: the complete message, including all clauses.
- expectedAgentIntent: a nonempty list of semantic behavior targets.

Optional fields:

- description: context and the behavior being tested.
- status: regression or future. Omitted status is treated as a regression target by convention.
  A label is not an assertion that the current implementation passes the case.
- previousAgentQuestion: an object containing text and optional requirements. Each requirement
  has an id and, for an item-specific question, an itemIndex. This is the actual question asked,
  not a question inferred from the missing fields.
- currentLeadState: a partial structured Lead snapshot. The seeds contain moveDetails only.
  The v0.1 adapter creates a fresh Lead and overlays moveDetails, retaining normal defaults
  for omitted fields. Omitted snapshots mean a fresh Lead; null means explicitly unknown.
  Unsupported snapshot fields are reported as NOT_RUN rather than silently ignored.
  No fixture needs live IDs, timestamps or a real customer message history.
- referenceDate: explicit YYYY-MM-DD for date interpretation; never substitute today's date
  or infer a year from model memory.
- expectedExtraction: a partial semantic projection of the normalized domain update after
  conversion, NOT the model's keep/set/correct wire format. Only supplied paths are expectations.
  Item entries match by type when unique, not by incidental extraction-array order.
  The pure short-photo shortcut may update state without an extraction patch, so its case
  deliberately specifies expectedStateChanges instead.
- expectedStateChanges: a map of dot-separated Lead paths to expected post-turn values.
  Numeric components select item indices in the seeded/appended item order. Values may assert
  a change OR preservation of a known/unknown fact. Omitted paths do not mean deletion.
- mustNot: forbidden behaviors, interpreted semantically.

Free-text notes such as specialAccessNotes are meaning-based expectations; equivalent Hebrew
wording is valid. The runner uses explicit fact-pattern checks for the two current access-note
scenarios; there is no general-purpose natural-language semantic comparator.
Do not require exact conversation prose unless a future case explicitly explains why exact
wording matters. Every real bug found during manual testing should become a permanent,
anonymized regression case. Keep IDs stable as the suite grows.

The seeds cover first-message item coverage, partial/grouped replies, contextual negatives,
dates, photo refusal, offered versus supplied dimensions, combined corrections, access
difficulty, multiple facts, early information, and non-linear/off-script behavior. They encode
preservation of known facts and asking only for missing facts. A dimensions offer is not a
numeric measurement; actual measurements use centimeters.

conv-011 and conv-025 (old-fridge removal) are explicitly future capability targets. The current domain does
not model an additional-service workflow. Its intent expectations preserve the desired behavior
without inventing production fields or claiming the service can already be fulfilled.

The expansion conv-016 through conv-025 adds ten intent/state cases: extra facts in an address
reply, an early date with complete dropoff details, an address-only grouped answer, pickup
correction during photo collection, a photo decline with offered dimensions, a photo decline
with actual dimensions, simultaneous measurements and a floor correction, stair carry despite
an existing elevator, unknown floor information pending a customer check, and a removal request.
The access case retains elevator=true while recording that the refrigerator cannot fit.
The unknown-floor case requires acknowledgement without inventing a value or satisfying the
missing requirement. Existing conv-001 through conv-015 remain unchanged.

## Multi-turn recovery checks

Run `node --import ./server/tests/offlineGuard.mjs --import tsx server/src/evals/conversationRecoveryMetrics.ts`
from the repository root. Append `--show-turns` to inspect each synthetic or anonymized
turn, the actual previous question, known move details, mock update, expected changes,
target and response. The command exits nonzero for mismatches. The same checks run under
`npm test` alongside the separate 34-case suite exercised by `npm run eval`.

[The scenarios](../../server/src/evals/conversationRecoveryCases.ts) use the Israel calendar
date 2026-12-17. Eight development conversations cover an anonymized reconstruction with
fictional addresses, synthetic variants, and a sequence adapted from conv-020 and conv-007.
Two synthetic conversations that supply one city's name while correcting the other belong
to one held-out family. Both wordings stay together and outside the extraction prompt.
The split concerns these offline examples only. Compound facts use hand-authored extraction
patches, and the fallback returns an empty update when a case omits a patch. The real
conversation handler selects any local shortcut and produces the next state's question.
The measurements say nothing about live model accuracy or the prevalence of these issues.

| Check | Before (`fa132c3`) | With conversation recovery |
| --- | ---: | ---: |
| Responses ending with the unchanged preceding question | 11/25 | 0/25 |
| Planned medium-size clarifications followed by progress | 0/4 | 4/4 |
| Turns losing or overwriting a known move fact outside the expected update | 0/23 | 0/23 |
| TV mentions missing a pending review marker | 2/2 | 0/2 |
| Responses flagged for unsupported commitments | 0/25 | 0/25 |

The same 10 episodes ran against both revisions. To reproduce the baseline, use the two
`conversationRecovery*.ts` modules from this revision in `server/src/evals` of a separate
local checkout of `fa132c3` and run the same command. The earlier workflow fails the new checks.
Progress requires both a clarification and the correct follow-up. Three replies identify
a size and one leaves the missing size explicitly open for review. Preservation counts
turns starting with existing inventory. Every undeclared change to a prior field, including
an unknown, fails the check. The commitments check covers quote, acceptance and handoff
states and a limited set of Hebrew markers for pricing, booking, sending or receiving a
photo. Inspect the transcript for other promises. No metric assigns a tariff.

## Pricing format and evidence quality

The file is a JSON array with unique stable IDs. Required fields are id, sourceQuality, items,
currency and outcome. Optional business fields may be omitted or null when unknown.

| sourceQuality | Evidence | Validation |
| --- | --- | --- |
| closed_job | Strongest evidence: an actual closed price is known. | closedPrice must be present. |
| quoted_only | A quote was sent; the final close price is unknown. | quotedPrice required; closedPrice absent/null. |
| historical_estimate | Internal or assistant estimate only; never ground truth. | estimatedPrice or priceRange required; quotedPrice and closedPrice absent/null. |

Do not mix categories when selecting reference data or reporting future evaluation results.
Historical estimates belong in their own cases. estimatedPrice is an optional extension for
that category so estimates are never mislabeled as quotes or actual closed prices.
Keep quotedPrice and closedPrice separate even when equal; negotiated jobs may have different
values. These fixtures are user-provided evidence, not independently audited financial records.
These examples do not establish a general pricing formula.

Other fields:

- items: generic type strings with positive integer quantities, or null for unknown counts; independent of the narrower
  supported item types in today's conversation workflow. Optional sizeCategory retains known size information.
- boxCount: a separate total; do not repeat boxes in items or count them twice.
- pickup and dropoff: optional floor, elevator, city and address fields. Prefer omitting
  addresses from pricing evals. Floor 0 means ground floor; false elevator is a known fact.
- requestedDate: YYYY-MM-DD or unknown.
- workers and vehicles: positive integer counts or unknown.
- specialDifficulty: an array of descriptions, or unknown. Null means not supplied, not
  "no difficulty"; an empty array means explicitly no extra difficulty.
- disassemblyAssembly: unknown, or an object with nullable disassembly/assembly booleans and
  optional notes. Do not infer these services merely from an item type.
- prices: strictly positive numeric currency units, never formatted strings. Unknown prices stay omitted/null.
- currency: v1 explicitly supports ILS only. Extend the allowlist deliberately before adding
  a dataset in another currency; future comparisons must not silently mix currencies.
- outcome: WON, LOST, OPEN or UNKNOWN.
- notes: anonymized provenance, missing information or qualifications only. Approximate box/item
  counts are explicitly qualified here; do not treat them as exact inventory measurements.
- evidenceNote: optional sanitized explanation of the source and what it does or does not establish.
- priceRange: optional historical-estimate range with positive min/max and min <= max. It can
  stand alone without an invented midpoint. If estimatedPrice is also supplied, it must lie
  within the range. Reference ranges cannot be attached to closed_job or quoted_only records.
- humanApprovalRequired: optional evidence that approval was required, not proof it was granted.

Original seed assumptions: each singular listed non-box item has quantity 1; the second job has two
televisions. Bed base and mattress are separate items. Box counts 8 and 25 are recorded
separately. The first job's box count and vehicle count are unknown, not zero or one.
Unspecified dates, extra difficulty and assembly/disassembly details remain null. The reported
ground-floor elevator in the second job is retained without reinterpretation. The original three
examples are closed_job / WON with quoted and closed prices of 450, 1200 and 2990 ILS.

## Job evidence versus historical pricing heuristics

Job-level evidence concerns a specific move, its known inventory/access conditions, and an
actual quote/close or an internal job estimate. A heuristic describes a reusable reference
band or possible adjustment without documenting a specific transaction. They must not be
mixed as equivalent evaluation targets.

closed_job is the strongest evidence because an actual final price is known. quoted_only is
weaker: a sent quote does not establish the final outcome or price. historical_estimate is
not ground truth and must never be promoted based on a recommendation alone. Source-quality
validation separates the categories; it cannot independently verify that a transaction occurred.

The historical expansion was checked against available repository/context evidence:

| Case | Dataset entry | Evidence retained |
| --- | --- | --- |
| C: small refrigerator and washing machine | pricing-004 | Approximately 750 ILS recommended; pickup floor 3 without elevator; dropoff floor 1, elevator unknown. |
| D: larger move, approximately 30 boxes | pricing-005 | Internal range 1,900–2,400 ILS and recommendation around 2,200 ILS; access difficulty at both ends, exact conditions unknown. |
| E: complex multi-item move | pricing-006 | Approximately 4,500 ILS discussed/proposed; human approval required for multiple points/floors/access complexity. |

All three additions are historical_estimate with outcome UNKNOWN and null quotedPrice/closedPrice.
The historical request is the source of these sanitized summaries. No available repository
evidence confirms that the recommendations were sent as quotes. In particular, the conditional
report of a roughly 2,000 ILS close for case D is not corroborated, so no closed price or WON
outcome is recorded for it. Approval of case E is also unknown.

Unspecified item counts are null, not fabricated quantities. The approximate counts for boxes,
plants and suitcases are retained as supplied and qualified in notes. The generic furniture
description in case D may overlap listed items; future evaluation must not double-count it.
Unknown workers, vehicles, dates, floors and elevator conditions remain unknown. Existing
pricing-001 through pricing-003 are unchanged.

### Historical pricing heuristics

These user-supplied Rick & GO references are historical, context-dependent design inputs,
not confirmed closed jobs or automatically enabled current pricing rules. Cases A and B
are documented here because they are item reference bands without a specific route/job;
cases F–J are rule-level references. None is represented by a fabricated job in the dataset.

| Reference | Historical amount/rule in ILS |
| --- | --- |
| A: small refrigerator | Around 300 |
| A: regular refrigerator | Around 350 |
| A: large / four-door refrigerator | Around 400–450 |
| B: washing machine | Approximately 280–320 |
| F: additional pickup/dropoff point | Around 200–300 |
| G: floors without elevator | Approximately 100–150 per floor, depending on job context |
| H: bed disassembly/assembly | Approximately 180–350 |
| H: wardrobe disassembly/assembly | Approximately 350–600, depending on size/complexity |
| I: waiting time | Approximately 150 per half-hour |
| J: student discount | Reported historical rule of 10% |

There are six defensible job-level cases, rather than a forced target of eight to twelve.
The references above remain available for future Pricing Engine design without contaminating
closed-job ground truth. A future Pricing Engine must not simply memorize examples or assume
every adjustment stacks independently. It should use deterministic rules with explicit
conditions and human approval for uncertain or complex jobs. Pricing Engine MOVING_PRICING_V0_1_3 enables
references A, B, F, G, H, I and J with explicit input requirements, plus documented provisional box/distance
assumptions. See the root README; no approval is automated.

The [pricing evidence register](PRICING_EVIDENCE.md) expands these references without changing
the engine. All current tariffs remain provisional. Closed bundles are strong only as supplied
job-level evidence, not isolated item tariffs or independently audited receipts. Repeated notes
are one source lineage. The latest evidence task explicitly supplies started-half-hour waiting
wording; the older note above said only per half-hour. The engine's existing rounding is unchanged.

`server/src/evals/loadPricingEvidence.ts` exports `loadPricingEvidence()` for the new register,
readiness map and readable audit, plus `parsePricingEvidence()` for in-memory validation. Its
standalone tests run under `npm test`; `npm run eval` continues to execute the existing six pricing
fixtures. Evidence validation checks structure, public-data boundaries and source/readiness
constraints; it does not prove transaction authenticity or tariff accuracy.

## Loader and validation

server/src/evals/loadEvalCases.ts exports:

- loadEvalInputs(): reads both JSON files and this README and checks public content, including
  decoded JSON strings; leaves case-level validation to the runner for per-case error reports.
- loadEvalCases(): additionally validates both complete datasets and
  returns conversationCases and pricingCases.
- parseConversationCases(value) and parsePricingCases(value): validate in-memory unknown
  JSON data, including decoded strings and unique IDs.
- The individual/dataset Zod schemas and inferred TypeScript case types.
- assertPublicEvalText(text): a conservative privacy tripwire.

The default loader resolves data relative to its module, so it works from server/src/evals
and server/dist/evals independently of the working directory. An optional directory URL
must end in a slash and contain both datasets and README.md. Compiled callers still need
the repository-level data/evals directory; the build does not bundle these JSON files.

The tests check parsing, minimal required fields, duplicate IDs in each dataset, valid source
quality/currency, price evidence separation, counts, dates, privacy patterns, and all public
files under this directory. There are no OpenAI calls in dataset validation.

Run from the repository root:

    npm test
    npm run typecheck
    npm run build
    git diff --check

## Eval Runner v0.1

The runner makes the dataset useful as a repeatable regression baseline for future CI.
Run from the repository root:

    npm run eval
    npm run eval:json
    npm run --silent eval:json

The last command suppresses npm banners for a clean JSON stream. Both root and server
packages provide eval and eval:json scripts; --json is also supported by the entry point.
After building, the compiled entry point can run as:

    node server/dist/evals/runEvals.js --json

The root scripts invoke the entry point directly. An integration test verifies that the
actual npm process exit code matches the JSON report. This avoids an installed npm workspace
wrapper behavior that could report exit 0 after a failing nested workspace command.

### What is executed

Conversation execution uses createLead/createMoveItem and the existing
processCustomerMessageWithExtractor workflow, requirements engine and response builder.
The adapter validates and overlays partial moveDetails snapshots; it does not implement
extraction, requirement ordering, pricing or response composition.

conversationFixtures.ts contains separately authored, typed offline extractor responses
for fixture-driven cases. They are normalized domain updates, not model outputs. conv-005
exercises the deterministic short-photo reply; conv-027 through conv-033 exercise bounded
date replies and unresolved date answers directly. These domain cases reject fallback extraction.
The fixture message must match the dataset message, otherwise the case is NOT_RUN.
The runner never derives fixture output from expectedExtraction or expectedStateChanges.
Changing an expected result therefore cannot change the behavior being tested.

PASS means the implemented workflow assertions passed under the specified fixture/domain
mode. It does NOT measure the model's ability to extract Hebrew, normalize dates or convert
measurement units. Fixture extraction comparisons test only the declared contract; deterministic
date cases exercise local calendar normalization. No OpenAI
module is imported by the runner, no API key is needed, and there is no live mode or AI fallback.

Supported checks include declared state changes, extraction projections, preservation of
undeclared state (including null, false and zero), avoiding already-satisfied questions,
avoiding unavailable photo requests, and explicit next-question/response intents. Cases may
also declare expectedExtractorCalls to verify that local replies require zero extraction calls
and compound messages reach the extractor exactly once.
Extraction items match by unique type. Response acknowledgements use small Hebrew keyword
patterns, not exact sentences; the access-note cases use explicit fact patterns. These are
limited assertions, not a model-based semantic judge.

A small, explicit set of mustNot wording families maps to automated invariants. Remaining
free-text policy statements appear in each JSON result's manualMustNot list and in a console
coverage notice. Passing those implemented checks does not imply that all natural-language
constraints were evaluated. Unknown intents, missing/stale fixtures, unsupported snapshot
fields and future capabilities are NOT_RUN with reasons, never silently counted as passes.

### Status, ordering and exit behavior

- Conversation results: PASS, FAIL, NOT_RUN, with mode, reason, checked assertions, failed
  assertions and remaining manual constraints.
- Pricing results: SCORED, PARTIAL_INPUT, NOT_SUPPORTED or INVALID. Each valid case stores the
  engine evaluation/snapshot and explicit comparison limitations. Complete supported inputs can be SCORED; partial subtotals never claim whole-job accuracy.
- Pricing summary counts valid evidence by sourceQuality, known closed/quoted prices, required
  evaluation approval requirements and historical ranges. Invalid rows count in total/invalid only.
- Results preserve input dataset order. Pricing evaluation IDs use the case ID; createdAt uses
  fixed synthetic audit time 1970-01-01T00:00:00.000Z, never an inferred job date. Conversation
  runtime IDs/timestamps are omitted, so identical input produces deterministic text and JSON.
- Any conversation FAIL, pricing INVALID, duplicate ID, loading/privacy/JSON error, empty
  pricing dataset, or run with no executable conversation cases exits 1.
- Otherwise the run exits 0. NOT_RUN cases are reported explicitly and do not fail a run
  with other executable cases. JSON status/exitCode matches the process result.
- Reports go to stdout only and are not saved in the repository by default.

### Current baseline

The current offline baseline is 32 PASS, 0 FAIL, and 2 NOT_RUN out of 34 conversation cases.

`conv-027` through `conv-034` cover the reported tomorrow/date-question loop with reference
date 2026-10-23, today, day-after-tomorrow across a year boundary, leap day, alternatives,
negation, a promise to check tomorrow, and a compound date/time/inventory reply. Successful
date replies acknowledge the resolved date and advance; unresolved answers keep the date
requirement pending. The compound case uses an already-normalized extraction fixture and
checks that the time and new boxes survive. Raw provider-date normalization and admission
limits are covered by mocked server tests rather than this workflow-only harness. The incremental
box count leaves the total unknown and prompts for the missing quantity under the existing policy.

`conv-026` permanently records the anonymized wardrobe-dimensions loop: temporary unavailability,
both disassembly and assembly, null measurements, retained dresser/40 boxes, a still-missing size
requirement visible to the owner, and progression to another collectable requirement. Assertions
reject re-asking unavailable dimensions or losing either service flag. Like other fixture-driven
cases, this checks workflow behavior rather than live model extraction accuracy.
The deterministic workflow acknowledges applied corrections (including corrections combined
with measurements), extra supplied information, and recorded access difficulties. A customer
will-check reply retains missing requirements while deferring that question for the current
response. Eval expectations, extraction fixtures, and runner assertions are unchanged.

conv-011 and conv-025 remain NOT_RUN: the additional removal-service workflow has no execution
adapter yet. PASS checks workflow with offline fixtures, not live model extraction accuracy.

All 6 pricing cases run: 0 SCORED, 5 PARTIAL_INPUT (002-006), 1 NOT_SUPPORTED (001),
0 INVALID. Source quality remains 3 closed_job and 3 historical_estimate. There are 3 known
closed prices, 3 known quotes and 1 historical range. All 6 evaluations require human approval;
that is distinct from the original single humanApprovalRequired evidence flag.
The runner returns PASSED / exit 0 for this baseline. Real assertion failures or invalid
evidence still produce FAILED / exit 1.

### Adding a real regression

Anonymize the failing message and state before adding a stable case ID. Record state/intent
expectations and relevant mustNot statements, keeping business facts separate from exact prose.
Add or update a reviewed offline fixture with an independently specified extraction result
and matching message, or leave the case explicitly NOT_RUN until an adapter exists.
For a new response intent or access-note meaning, add a small explicit assertion and a runner
test. Retain every real failure as a permanent case. A future CI job can run npm run eval;
do not change expected results or fixtures merely to hide a production regression.

### Pricing Engine v0.1 adapter and comparisons

hydratePricingLead.ts maps facts into a fresh structured Lead, never parsing messages/notes or
using reference prices as inputs. boxCount becomes one box item; duplicate box representations
are rejected. Unknown values remain null, floor 0 and elevator=false remain known, and missing
addresses/dates are not filled. Historical inventories default to incomplete because these examples
do not establish full exact counts. specialDifficulty stays explicit external context.

The optional pricingContext object accepts explicit distanceKm/distanceBand, estimatedDurationHours,
pickupPoints/dropoffPoints, pickupElevatorFits/dropoffElevatorFits, item-specific fit-check arrays
pickupElevatorFitRequiredItems/dropoffElevatorFitRequiredItems, and inventoryComplete. Existing
workers and specialDifficulty fields supply those facts separately. No existing fixture was changed.
Fixed audit metadata makes the full evaluation, including snapshot and fingerprint, reproducible.
The pricing-only singular convention independently considers refrigerator and wardrobe rows. It
requires inventoryComplete=true, known item types throughout the inventory, exactly one row of the
relevant type, null quantity and null description. Unsupported furniture or box volume does not
cancel an otherwise safe singular refrigerator assumption. Inferred quantities and their per-type
index metadata exist only in detached pricing input, never in the Lead or historical evidence.
Historical inventories remain incomplete by default and do not gain inferred quantities.
The demo's registered 20 km route fixtures are not injected into historical evaluations. Version
MOVING_PRICING_V0_1_3 changes mixed-load component eligibility and confidence grouping without
changing monetary rates or historical evidence.

References A/B supply refrigerator/washing-machine bands; G supplies stair work. F/H/I/J supply
explicit stop/service/waiting/discount heuristics. New box-volume and numeric-distance assumptions
are centralized and documented in README.md, never inferred from closed-job totals. Pricing context
also accepts waitingMinutes, studentDiscountEligible and per-item serviceComplexity. No historic
fixture was filled with invented distance, inventory, service or access facts. Service tariffs require
one item, explicitly STANDARD complexity and no explicitly pending dimensions; unresolved service
scope stays unpriced. An elevator alone does not generate a fit warning: unknown fit matters only
for explicitly designated items. Known supported-load stairs remain priced separately from
unsupported furniture access. Overlapping unsupported-transport, service, dimension and quantity
risks for one item incur only their largest deduction, while all distinct review notes remain visible.
Unknown dresser services are not applicable by default and no longer manufacture service warnings.
Relevant unknown bed/wardrobe services remain clarification issues; explicitly requested services
remain distinct. This corrects applicability and wording without changing tariffs or amount formulas.

The mixed-inventory regression is tested separately from these six historical records: a LARGE
refrigerator, one unsupported wardrobe and 15 boxes; floor 2 pickup without elevator; floor 3
dropoff with elevator; date 2026-11-08; no refrigerator photo and unavailable wardrobe dimensions.
With a registered synthetic 20 km route, supported components are refrigerator 425, boxes 150,
pickup stairs 250 and distance 75: **900 ILS**, range **750-1,050**, confidence **40**. With an
unregistered route, distance remains missing: **825 ILS**, range **700-950**, confidence **30**.
Both are partial recommendations requiring owner approval. Wardrobe transport, service and access
remain unpriced, its pending dimensions remain unresolved, and no quote is sent automatically.
These deterministic scenarios are not new closed-job evidence or accuracy targets.

Current subtotals: 001 unavailable, 002 = 75, 003 = 1,175, 004 = 975, 005 = 550, 006 = 250 ILS.
Case 003 now retains the washer/box subtotal plus supported-load stairs at both ends; unsupported
furniture and its separate access work remain manual. The historical record itself is unchanged.
All cases lack route distance and other job facts; 001 lacks any supported component, the others
are partial. Unsupported furniture transport remains unsupported even when its assembly service
can be priced. See the root README for precise rules, confidence and per-case limitations.

Closed-job reports include recommendation, quoted/closed amount and absolute/percentage difference
when a recommendation exists. Historical estimates remain informational, including range comparisons.
Completeness is reported separately from manual-review status. Complete supported jobs are SCORED;
partial numeric inputs are PARTIAL_INPUT; no numeric component is NOT_SUPPORTED. Differences never
fail a run. Invalid evidence or structural invariants produce INVALID and exit 1. No evaluation
expectations or historical prices were changed to manufacture agreement with provisional rules.

### Quote finalization and acceptance regressions

Pricing evidence and final commercial quotes remain separate. A partial engine amount is only a
subtotal, not a whole-job offer. Domain/HTTP/client tests verify that partial or CANNOT_PRICE results
require an explicit positive owner-entered total, confirmed scope and acknowledgement of omitted
costs before sending. The owner may use the subtotal intentionally, but ordinary APPROVE cannot
silently make it a complete offer. Complete/current recommendations still require an explicit
owner action and any unresolved review acknowledgements.

These workflow tests also retain photo requirements: unsupported dresser pricing must not suppress
a collectable refrigerator photo question, unavailability must not repeat the request, and an owner
decision to proceed without a photo must not mark it RECEIVED or SATISFIED. Access tests keep pickup
and dropoff independent, including valid floor 0 and elevator=false. Disassembly-only updates do
not fabricate assembly.

Quote tests use a versioned scope and current acceptance-question context. Clear acceptance records
the approved quote amount/identity, not an amount parsed from customer text. Mixed changes, other
questions, stale quotes and repeated submissions cannot silently approve changed work or duplicate
acceptance. WON in this demo means commercial acceptance with manual coordination pending, not a
scheduled or completed move. This runtime meaning does not alter the historical evidence categories
or claimed outcomes in pricing-cases.json.

`server/src/demo/quoteFixture.ts` and the opt-in `npm run demo:quote --workspace server` server provide
a synthetic browser sequence after `npm run build`: large fridge, small dresser and 15 boxes;
pickup floor 2 and dropoff floor 1 without elevators; requested date 2026-11-08, using fixed reference
date 2026-10-07; photo unavailable. The engine subtotal remains **950 ILS**, with dresser transport/access
and distance omitted. The example owner finalizes **1,200 ILS**, explicitly acknowledges omitted costs
and the absent photo, and the customer accepts that quote. Both totals are preserved separately.

This fixture is an injected deterministic extractor with exact supported messages, not a live model.
No quote/acceptance test calls OpenAI. The HTTP and React suite checks this lifecycle separately from
the conversation and six historical pricing eval records. No historical fixture or eval expectation
is weakened or relabeled as a closed job because a local demo quote was accepted. See the root README
for exact messages, browser steps, server protections and remaining local-demo limitations.
