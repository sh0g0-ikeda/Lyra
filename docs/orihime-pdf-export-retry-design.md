# Orihime PDF export retry repair

## Evidence and scope

The production API records an accepted PDF export followed by repeated `409 CONFLICT: An equivalent episode export is already active` responses. The browser creates a new random idempotency key on every click and loses the accepted job ID on retry/reload. The generic start error hides this distinction.

Preserve the existing Lyra API, ownership checks, active-export uniqueness, queues, worker permissions and receipt relay contract. Repair only the Orihime client's export admission/resumption and safe progress/error handling unless runtime investigation independently identifies an operational fault.

## Contract and design

Spec basis: Unified Spec product/export boundary, architecture, authentication/authorization, persistence/tenancy, bounded external calls, active-job uniqueness and verification gate. Existing export route/service/repository schemas remain authoritative.

Extract export orchestration into a testable browser helper. Persist one current export attempt, containing a content fingerprint, an opaque idempotency key and the accepted job ID, without credentials or signed URLs. Save the attempt before admission so a lost response can be retried safely. Reuse it for unchanged pages and title; invalidate it when generated images change. Resume status polling after retries/reloads, single-flight concurrent calls, and retain pending attempts through network errors/timeouts. Clear the attempt on terminal failure and when the exhibition session ends. Preserve authorization and organization scope on every request.

For an already-active export created by the older client, handle the specific duplicate-admission conflict with bounded waits instead of immediately failing. Do not retry arbitrary validation/ownership conflicts. Distinguish authentication, validation, temporary server/network failures and terminal export states using stable Japanese messages; never expose raw server text or secrets. Show progress while queued/processing.

## Verification and delegation

Write meaningful regression tests first: same request/key after lost admission response; accepted job resume after interrupted polling/reload; new image creates a new attempt; concurrent clicks share one workflow; legacy active conflict waits safely; ordinary conflicts are not blindly retried; terminal failure permits a new attempt; session end clears transient state. Extend browser coverage for an interrupted export followed by retry, progress, the compact QR, and the unchanged store/PDF flow.

Use offline unit verification and CI lint/build/browser checks; do not retry local browser/build or production web-request scripts previously rejected for ambient external telemetry. Root owns production logs, runtime state, integration and deployment. Delegate the API/idempotency contract review and then the disjoint PDF helper with its unit tests; root reviews and integrates all changes. Continue from the isolated Orihime branch because the original checkout contains unrelated user edits; do not revert or publish those paths.

## Portrait printing correction

The user clarified that the physical sheet must be A4 portrait. The earlier landscape layout placed portrait manga inside landscape cells and wasted space. Use portrait A4 on both sides of the same duplex sheet. Retain page 1 upper right, 2 upper left, 3 lower right and 4 lower left. Resize the four cells to portrait proportions within the printable area, and adapt the vertical screenplay/title bands to the same portrait back without altering the manuscript. Keep a small height tolerance to avoid an additional blank page from browser rounding. Root owns this small geometry correction and its unit/browser checks; further delegation would add coordination without an independent implementation boundary.

Verify CSS portrait dimensions, each cell being taller than wide, rendered page positions, actual PDF portrait dimensions, exactly two physical PDF pages, and complete screenplay text extraction. Persist a front-side image as visual evidence alongside the existing back-side checks.
