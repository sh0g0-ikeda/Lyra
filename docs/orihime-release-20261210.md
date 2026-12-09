# Orihime implementation and release verification — 2026-12-10

## Result

The episode-bound Orihime implementation is complete in the feature branch. No
production deployment, new APK, store release, or OTA publication has occurred for
this candidate. Two local released-client compatibility audits passed against the
same production-source digests. These are API/client-contract audits, not physical
device or production-database verification. The production release decision remains
blocked by the items below; do not describe the production release checker as green.

## Candidate identity

- Server source digest: `47d84ed7263c498f203b1a9dcf48de5a3c451dce4b318bf374220bb1d2ca035b`
- Mobile source digest: `728d1cba23369f5c5402049e229e3f9ad5f35f0bdfb04795f0f3d4edd90a7331`
- Migration 062 SHA-256: `22a15dc7f9fec97a78cb62543d7c9db512bf94f1e0dd5d9a6b8afdd10f26f1f1`
- Orihime schema fingerprint: `5d7aecdf4089efdfe25669ff07c8610f65bae0c8a489b16643ee29aaeb16feeb`

The digests hash sorted repository-relative paths and file contents. Server includes
`src`, `worker`, `scripts`, `migrations`, `packages`, and backend package/compiler
inputs; Mobile includes its source, assets, dependency locks, and build configuration.
Test/document-only edits do not change these production-source digests. Local
`candidate-stamp.cjs` manifests retain individual file hashes before and after each
audit. Applied migrations 001–061 are unchanged.

## Released-client audits

| Client | Archived source | Round 1 | Round 2 |
| --- | --- | --- | --- |
| 1.0.14 ordinary editor | `998bb1251e66b4856a877f42d6633ed09feeff32` | 8/8 | 8/8 |
| 1.0.15 ordinary editor | `2dae8b12d471082da00a00374dd7fbecb4db4413` | 8/8 | 8/8 |
| 1.0.15 APK 119 chat | `dce67e7e40fc4415b59479ab4717774a09e7b099` | 2/2 | 2/2 |

Each round creates new synthetic PostgreSQL data and calls the candidate Hono app
through the unmodified released client and strict response schemas. The 229 archived
source files for each ordinary client match their Git blobs. APK 119 uses its actual
archived AgentApi and notification parsing/navigation code. Provider, queue and
storage adapters are substituted in these compatibility tests; authentication uses
the real JWT verification path with synthetic test signing keys.

Coverage includes session/balance, work bootstrap, chapter/episode/character/state/
page/panel/frame reads and edits, generation quote/accept/cancel/refund, an old editor
reading and re-editing agent changes, admission OFF, ordinary job isolation, chat
capability/resolve/send/upload/settings/history/cancel, assistant-image visibility,
and a v2 action-required push opening a v1 chat that can still be read and stopped.
Separate integration tests cover approvals, adoption, undo, authorization, credit
transactions, cancellation and restart. The archived APK 119 fixture does not itself
exercise successful approve/reject/adopt/undo operations, and it cannot display new
v2-only choice/charging controls.

Local evidence: `.tmp/compatibility-audit-{1,2}/receipt.json`, original JSON test
reports, request logs and before/after manifests. Round 1's receipt-assembly script
initially failed on a PowerShell boolean literal after the tests completed; the
receipt was reconstructed from the saved original successful reports and matching
source manifests. No failing test was reclassified. Round 2 completed normally.

## Functional and engineering checks

- Mobile: 225 suites / 1,549 tests passed, including the real screen/Hono/PostgreSQL
  creative flows; typecheck, lint, API contract freshness and Expo doctor passed.
- Android and iOS Metro production bundles exported successfully. These are not
  signed APK/device execution results.
- Web: lint/build and 18 tests passed; Playwright smoke passed 106 tests with five
  pre-existing skips. No Web source changed after those checks.
- Fresh migration through 062 and all 77 deployment data invariants passed on a
  dedicated local PostgreSQL 16 database. PostgreSQL 18 integration checks also ran.
- Full backend preflights exposed test-runner portability/cleanup issues and a
  source/test mismatch while the provider-schema fix was being written. Those
  failures were corrected and targeted checks passed. Clean-tree CI is required
  before treating the final backend verification gate as complete.

Real `gpt-6.1-terra` checks also passed: two button alternatives without mutations,
official character reads followed by one hair-color operation preserving unrelated
fields, and image understanding of a synthetic red PNG. The first real planner call
found an `invalid_json_schema` rejection; provider-only nullable required fields now
preserve the existing internal/public optional-field contract, with regression tests
for both v1 and v2 planners. This follows the documented Structured Outputs required-
field rule: https://developers.openai.com/api/docs/guides/structured-outputs .

The real meter persisted actual usage, including a positive 30-minute cache write,
and replayed the stored response with zero additional provider calls or balance
change. One measured call had 3 uncached input, 2,570 cache-read, 230 cache-write and
315 output tokens: component rounding yielded 1,995 microUSD, the synthetic 21%
surcharge 2,414 microUSD, and the synthetic FX of JPY 180/USD 434,520 microJPY,
matching the settled database record. Funding was synthetic promotional capacity;
this does not verify production paid-credit revenue evidence. Eight bounded
Responses calls were sent including the initial rejection; no image-generation
calls, production DB access or Secrets Manager access were used in this smoke.
Evidence is retained under `.tmp/orihime-live-smoke/` without credentials.

## Important fixes included

- One operation per v2 proposal; important changes, paid images and adoption use
  separate buttons. Busy chats reject additional instructions until stopped.
- Existing autofill/creative/export/job services remain the execution boundary.
  Durable job linking, cancellation, revisions and replay preserve completed work.
- Initial 50%, partial refill/carry and default auto-refill use scoped funding lots;
  paid capacity is capped by evidenced revenue at a minimum 30% token-cost margin.
  Unknown purchase revenue fails closed; known free funding remains promotional.
- Insufficient balance, insufficient per-call capacity, stale pricing, unknown spend
  and incomplete output have distinct recovery behavior. Fresh-pricing recovery is
  bounded and authorized; charging does not restart held or incomplete responses.
- Clean editor drafts refresh after agent edits; actual unsaved edits remain intact.
  Entity/Episode save uses the original hydrated revision. Page/Panel/State/Scene
  have no backend CAS-token contract, so the new client blocks known conflicts;
  this does not add server-level concurrency protection to older clients.
- Adopted images remain in the conversation. v1 history now includes authorized
  assistant attachments in the existing bounded artifacts array.

## Production release blockers and required sequence

1. Production paid-credit price/provenance aggregates have not been read. Automatic
   approval review rejected the proposed in-memory application-secret retrieval and
   read-only production billing aggregation for lack of explicit authorization.
   The user's permission request remains pending; do not bypass it through ECS or
   another secret path. Existing unpriced store credits cannot fund paid Orihime
   capacity until trustworthy price evidence is available.
2. Current production Web image-client configuration shares a Cognito client with
   Mobile (`WEB_IMAGE_CLIENT_SHARED_WITH_MOBILE`). The earlier release-specific
   exception is not reused. A dedicated Web client/session transition and renewed
   release checks are required; keep installed Mobile clients accepted.
3. Production needs verified pricing/FX/revenue evidence, an immutable pricing
   manifest and an operated expiry/update procedure. An env version string alone
   does not verify a rate. Update API/generation workers and retire old tasks first,
   then update the recovery-owning agent worker last; attest all roles before new
   admission. Expired prices block new calls but retain incurred-cost settlement.

Only after these gates and final CI are clear may deployment proceed: deploy the
dual-061/062 binary with Orihime admission/drain OFF to every attester, retire older
tasks, apply only additive 062, verify exact schema/history/invariants, restart and
re-attest all roles, then enable with a valid pricing manifest. Preserve rollback to
the dual-schema binary/admission OFF. Never drop the schema or revert to a 061-only
binary after applying 062. After successful production verification, build a signed
production-connected APK on an isolated channel. Store/OTA publication is excluded.
