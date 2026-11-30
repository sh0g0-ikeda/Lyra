# Orihime PDF export latency and stalled manga generation

## Baseline and scope

The deployed backend source is `f9a0446d7d27be1adc8b44a1b879141d1116e0d8`
and its image is `sha256:df91ecab20af9ea17a87a5ca961cfc5eec52e4bfca19a272fc6a454768c7aa2f`.
Orihime frontend source is `44fbbcfd7b044f24323712324afa79f569adde73`.
The parent checkout contains unrelated user changes; do not switch, reset, pull,
or include those paths. Changes are isolated here and published from exact GitHub
baseline trees on task branches. Preserve suspended staging.

User requests: reduce smartphone receipt waiting and diagnose, repair and recover
the current stalled manga image generation. Do not infer the generation cause
from PDF timing; inspect scoped live jobs, batches, worker events and credit state.

## Specification basis and boundaries

Unified Spec sections 3 (Architecture), 4 (Authentication and authorization),
5 (Persistence and tenancy), 6 (Generation jobs), 7 (Credits and billing),
8 (Input and output safety), 9 (Availability contract), 10 (Verification gate)
and the production staging suspension govern this work.

PDF baseline evidence: a real completed four-page export took 190.575 seconds
from acceptance to completion, and 2.2 seconds from worker startup to completion.
Shared export enqueue skips the generation worker's immediate warm control.
Add best-effort warm control only after successful durable enqueue and only for
the queue consumed by that worker. A warm failure must neither fail acceptance
nor duplicate dispatch; retain queue/outbox fallback. Cover runtime wiring and
maintenance redispatch so the relevant production profile receives the hook.
Leave dedicated export queues and disabled export paths unchanged.

For generation, determine whether the stop is active processing, a terminal
provider error, missing worker capacity, a paused batch, or insufficient balance.
Use existing reconciliation/resume/refund contracts. Do not mark images complete,
invent credit, duplicate paid work, clear valid images, or mutate job rows ad hoc.
Persist the confirmed cause and final repair here before changing its behavior.

### Confirmed manga stop

Scoped live evidence: the current episode's skeleton and story autofill completed;
its page batch has no admitted image job and no generated page. The account has
1 credit; each page costs 3 and the approved maximum for four pages is 12.
The browser sent 135 successful resume calls between 07:57:54 and 08:03:12 UTC.
Page 1's revision changed at 08:02:22, later than the initial pause; the batch then
correctly became `needs_review` with `INPUT_CHANGED`. Do not weaken this revision
check or describe the late revision failure as the original pause.

Fix Orihime's unconditional paused-batch resume loop. A new pause ends the busy
state with an actionable Japanese message. Preserve its request key and accepted
batch so an explicit retry can resume it once; do not automatically create a new
paid batch on an ambiguous transport result. Capacity pauses and insufficient
credits require different messages. Changed-input review requires a new quote
from the current saved input under the existing explicit retry flow.
Keep the ordinary production Lyra client unchanged. Account funding is separate
from code correctness; do not manufacture credits or falsify a purchase/refund.

The user subsequently explicitly authorized setting the exhibition account's
balance to 10,000 credits. Perform a one-time audited operator allocation under
the balance row lock, recording the exact credit delta and a unique operation
description. Do not create Stripe payment records or event identifiers. Repeating
the operation must not replenish credits spent after this allocation. Complete
the existing saved manga through its public API with current-input approval.

No API schema, tenancy, image model, pricing, saved manga, print layout, QR token
format or receipt expiry changes are planned. Secrets remain in runtime memory;
private diagnostics must omit tokens and signed URLs from output.

## Verification and delegation

Write failing tests first for enqueue/warm success, send failure, warm failure,
and shared versus dedicated runtime wiring. Add generation regression tests for
the demonstrated cause. Run focused tests, backend build and the applicable full
CI gates; frontend changes additionally require lint/build and browser smoke.
Deploy by guarded current task definition/image comparison, preserving service
counts and autoscaling. Prove fresh PDF completion, anonymous receipt/PDF download,
and the affected manga's actual page/job/batch state after recovery.

A bounded Terra worker owns export queue/wiring tests and implementation. Root
owns live diagnosis, secrets, generation repair design, integration and production
operations; a separate read-only Terra review may examine batch failure handling.
