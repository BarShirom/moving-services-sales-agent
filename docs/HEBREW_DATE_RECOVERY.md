# Hebrew date replies and AI recovery

This revision is implemented and verified locally. It has not been deployed.

## Evidence and uncertainty

The prior deterministic date-reply path accepted numeric dates only. The extraction
prompt explicitly told the model to leave Hebrew relative dates unresolved, and
the context advertised `relativeDatesSupported: false`. An empty extraction left
the date requirement missing, allowing the same question to appear again. This
code path explains the reported symptom; it does not establish what the historical
provider returned for the particular screenshot.

The AI-closed banner is separate evidence of unavailable AI processing. The
screenshots do not establish whether budget, operator closure, configuration,
expiry or another gate condition caused it. No production investigation was run.

Review also found that the existing public-beta gate wrapped processing failures
as closed-window errors even while its policy kept the gate open. This revision
preserves the original processing error when that gate remains open. Legacy
trial failures still latch closed, and genuinely closed admission remains closed.

## Changes

- `normalizeRequestedDate` supports exactly `היום`, `מחר`, and `מחרתיים`, using an
  explicitly supplied calendar reference. UTC calendar arithmetic follows the
  application's existing `Asia/Jerusalem` conversion; the normalizer reads no clock.
- The active missing-date question accepts isolated supported replies locally.
  Narrow negation, alternatives, unsupported weekday replies and deferrals retain
  the missing date. Compound messages retain the complete extraction path.
- Date acknowledgements include the resolved `DD/MM/YYYY` date. Unresolved replies
  ask for a full date or acknowledge that the customer will check later. Requirements
  are never marked complete to suppress a question.
- Prompt, schema description and extraction context agree on the three supported
  tokens. AI copies the relative token; application code normalizes it. Negated,
  ambiguous and unsupported date meanings stay unresolved.
- Known-date changes still require explicit correction. The old quote is invalidated
  or accepted work requires review under the existing workflow. Suggested prices,
  historical decisions and immutable quote amounts remain separate. The correction
  acknowledgement is retained in the quote-review response.
- Closed AI, failed processing and successful unresolved replies have distinct
  customer behavior. Failed sends preserve the draft, transcript, lead, pricing
  and owner state. Provider diagnostics stay out of customer messages. A local
  success does not claim AI was reopened. There are no automatic retries.
- Open-beta processing failures retain their reserved allowance and original error;
  closed gates and legacy failure latching keep their existing behavior. Operator
  diagnostics follow the same distinction, before the existing durable outcome.
- Eight conversation eval cases cover local resolution, ambiguity, deferral and
  compound facts, including explicit extractor-call expectations. Incremental
  box counts do not become invented totals.

## Verified conversation examples

With reference date `2026-10-23` and the date question active:

**Before (reported)**

Agent: באיזה תאריך תרצו לבצע את ההובלה?

Customer: מחר

Agent: באיזה תאריך תרצו לבצע את ההובלה?

**After (captured from local execution)**

Customer: מחר

Agent: רשמתי את תאריך ההובלה המבוקש: 24/10/2026. אפשר לצרף תמונה של המקרר (פריט 1) לבדיקה?

Stored date: `2026-10-24`; extractor calls: **0**.

Customer: מחר או מחרתיים

Agent: לא הצלחתי לזהות תאריך הובלה ברור. אפשר לשלוח תאריך מלא בפורמט יום/חודש/שנה?

Stored date remains missing; extractor calls: **0**.

Customer: מחר אבדוק ואעדכן

Agent: אין בעיה, כשתדע אפשר לעדכן אותי.

Stored date remains missing; extractor calls: **0**.

On closed AI, the client labels the error `עיבוד ה-AI סגור` and states
`הטיוטה נשמרה ולא נשלחה שוב אוטומטית.` It appends no successful conversation turn.
On a processing failure with admission still open, it labels the failure
`לא הצלחנו לעבד את ההודעה` and permits an explicit later submission.

## Verification and release impact

Verification uses mocked providers, injected dates/clocks and the offline network
guard. Coverage includes month/year/leap boundaries, Jerusalem midnight and DST,
missing/invalid reference dates, existing numeric dates, compound facts,
correction/quote freshness, failed-state preservation, unchanged reservations,
closed gates and session expiry.

Run `npm test`, `npm run eval`, `npm run typecheck`, `npm run build` and
`git diff --check`. The two existing future conversation cases remain unrun;
the pricing evals remain informational rather than commercial accuracy scores.

Final local results: **656 server tests and 95 client tests passed**; conversation
evals **32 passed, 0 failed, 2 future cases not run**; all six pricing cases evaluated
as informational inputs. Both workspace typechecks, application builds and the
whitespace check passed. Node's Windows user lookup failed inside the sandbox;
the verification run outside that restriction retained the offline guard.

The task-only commit lives on `fix/hebrew-date-recovery-20261025`, based on the
locally available `01b2ede`, in `.codex-worktrees/hebrew-date-recovery-20261025`.
The original mixed working tree and its unrelated work were preserved.

Relative weekdays and broader natural-language calendars remain unsupported.
Invalid numeric calendar dates retain their existing rejection behavior.
Complex message interpretation still depends on extraction; mocked checks do not
establish live-model accuracy. Acceptance still awaits manual coordination.

Release impact is limited to client/server conversation behavior and extraction
instructions, plus offline tests/evals and documentation. There are no tariff,
dependency, model, SDK, budget-cap or storage changes. No credentials, provider
requests, AWS operations, container image builds, publication, push or deployment
were used. Production behavior changes only when this revision is deployed.
