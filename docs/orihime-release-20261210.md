# Orihime implementation and release verification — 2026-12-10

## Result

Orihime is deployed and enabled in production. The application image is built from
`2172c8d58397e0b17f8a37dd0110375e5718c548`; the separately deployed pricing controller
includes the verified ECS/S3 CLI fixes through `dabff8b33c8b6ec89ed15565caf1730a7ae7dd8d`.
Both full CI runs passed (48475050826 and 48480590084). Server and Mobile production
source digests below remain identical to both strict released-client audits.

Signed APK 1.0.15 (120) is available on the isolated internal EAS channel. Its signature,
package, version, production API/Cognito, embedded Hermes feature content and absence
of staging/smoke content were verified. The channel has no OTA updates at the recorded
check. No store submission, OTA publication or PR merge was performed.

Two local old-client audits passed 18/18 each. Production migration 062/063 then
committed atomically and passed 78 data invariants. The unchanged release checker
passed backend-only 88 checks and new-mobile 101 checks with zero violations and no
special exceptions. These checks do not claim a physical-device installation test or
a real customer's complete creative workflow. Provider smoke is described separately.

## Candidate identity

- Server source digest: `46ac05fd5507b3425ac836b594562ba20df09000176083bb660dfadccf9832f6`
- Mobile source digest: `728d1cba23369f5c5402049e229e3f9ad5f35f0bdfb04795f0f3d4edd90a7331`
- Migration 062 SHA-256: `22a15dc7f9fec97a78cb62543d7c9db512bf94f1e0dd5d9a6b8afdd10f26f1f1`
- Orihime schema fingerprint: `5d7aecdf4089efdfe25669ff07c8610f65bae0c8a489b16643ee29aaeb16feeb`
- Migration 063 SHA-256: `b80016a9300a16050c2cf4e7da2df5eaa5ef1a5f55844b4f8446808a720ea883`
- Stripe grant evidence fingerprint: `db21a77cd24cbc1345c0e209b6a9089a9ff7e8494b9c799ffd3713c4cbf36180`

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

Current evidence: `.tmp/compatibility-stripe-evidence-final-{1,2}/receipt.json`,
original JSON reports, request logs and before/after manifests. Both rounds passed
18/18 with zero skips, identical server/Mobile hashes, fresh synthetic PostgreSQL
through 063 and a separate Web client allowlist. The APK 119's three archived source
files also match their Git blobs. The older `.tmp/compatibility-audit-*` receipts
are superseded. An intermediate round passed both ordinary clients but its APK
harness hook failed after a missing test-only import; it is retained as failed and
is not counted. Both final rounds ran afresh after that harness fix and the final
organization-credit constraint change.

## Exact Stripe funding follow-up

The former same-credit-count fallback could select a different payment. Migration
063 now binds a verified Stripe event, payment and ledger grant one-to-one, with an
immutable price/credit snapshot. Verified checkout/invoice grants write evidence in
their existing transaction. Missing evidence stays unknown-paid, never promotional.
Existing ordinary billing continues before 063; Orihime admission/draining requires
the exact 062+063 schema. Account anonymization retains financial records.

Real PostgreSQL regression tests found two organization cases: actor-less grants
need NULL-safe scope equality, and the existing `purchased_grant` writer was rejected
by older type/sign constraints. Both are fixed without changing the API ledger kind.
The expanded type is positive and organization-only. Old grant/consume/refund/reversal
constraints remain enforced. Zero-price coupon evidence is retained for billing but
cannot be treated as positive paid Orihime revenue.

Targeted verification: 153 schema/guard/release/invariant checks, 59 billing/provenance
unit tests, 9 real-PostgreSQL Stripe evidence cases, and 37 Orihime budget cases passed;
backend build and diff checks passed. Direct DB tests cover immutable UPDATE/DELETE,
event/scope/amount/bucket mismatches, transaction rollback, idempotency and pre-063
billing. Independent review found no remaining blocker in this change. Full CI passed
for the application image commit 2172c8d5 and final controller commit dabff8b3.
Earlier CI remains historical baseline evidence.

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
  failures were corrected and targeted checks passed. Clean-tree CI for both final
  application and controller commits passed; the final backend verification gate is
  complete.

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

## Production release controls and resolved prerequisites

1. After explicit user permission, production price/provenance aggregates were read
   in a dedicated read-only ECS task that exited successfully. No serving service or
   database data changed; credentials stayed in memory. Historical Stripe records
   lack grant metadata, and historical store events lack verified price evidence.
   The user could not confirm manual grants as all free, so these remain unknown;
   existing Lyra balances and ordinary spending remain unchanged. After a separate
   explicit user approval, configured Stripe prices were read without mutations or
   persisting credentials on December 10. The lowest listed revenue is JPY 10 per
   credit (Standard/Premium); actual paid-lot evidence still caps discounted revenue.
   This resolves the earlier approval rejection for this specific query. Exact historical
   reconciliation may never infer links from price, count or timestamp proximity.
2. At the start of this release, production Web image-client configuration shared a
   Cognito client with Mobile (`WEB_IMAGE_CLIENT_SHARED_WITH_MOBILE`). The earlier
   release-specific exception was not reused. Both the main Web and separate
   4-page Web were moved to a dedicated browser client, and the release checks passed.
   The existing Mobile client and callbacks were preserved. Web sessions require a new login;
   old cached Web tabs may need reloading. Do not reuse the secret-enabled Web client
   for browser code. A new public browser-only client `3m70i21ohh9nfg00oo36g2albl`
   was created with the same pool, Google/COGNITO providers and HTTPS Web callbacks.
   The existing Mobile client was not modified. Browser build configuration now
   targets this client. API acceptance and both frontend publications are now verified;
   Web-only image access admits only the new browser client, while the existing
   Mobile client remains accepted for ordinary APIs.
   This is configuration wiring; the image build verifies the new audience, excludes
   the shared audience in the new entry, and preserves archived asset hashes.
3. Production needs verified pricing/FX/revenue evidence, an immutable pricing
   manifest and an operated expiry/update procedure. An env version string alone
   does not verify a rate. Update API/generation workers and retire old tasks first,
   then update the recovery-owning agent worker last; attest all roles before new
   admission. Expired prices block new calls but retain incurred-cost settlement.

   The agent pricing controller is implemented under `ops/release/orihime-pricing.mjs`
   and `ops/production/orihime-pricing-refresh.mjs`. It checks the exact reviewed
   OpenAI pricing document and ECB reference rates every six hours. Only unchanged
   reviewed provider/catalog hashes permit a new 48-hour snapshot; renewal starts
   within 24 hours of expiry. FX uses integer rounding, a 10% reserve rounded upward
   to the next JPY 10, and a JPY 180/USD minimum. The 10% Japanese API-tax reserve is
   conservative policy, not a claim that an account invoice was inspected. These
   reserves and finite polling intervals are not guarantees against arbitrary future
   provider/FX changes. Paid capacity is independently capped by actual credit-lot
   revenue with a 30% minimum margin on metered token cost.

   A confirmed price change or breached FX reserve drains and expires all four
   provider-capable roles, keeping incurred-cost settlement. Fetch failures never
   extend the last verified expiry. Ordinary editor/Mobile calls remain available.
   The controller may roll only the pinned, source-attested application image and
   preserves non-pricing task settings/tags. Concurrent deployments and manual
   admission holds are never overwritten. Primary execution is bounded to 40 minutes,
   failure cleanup has a separate 10-minute budget, and the process exits by 55 minutes.

   The initial CloudFormation schedule is unconditionally DISABLED. Enable it only
   after seed/hash and active manifest verification, a successful isolated controller
   check, and four-role runtime attestation. History is content-addressed; the bucket
   policy requires create-only writes and denies history/version deletion. There is
   no automatic history expiry. The controller has no direct secret, database or
   payment permissions; its deliberate ECS/PassRole privileges are limited to four
   production services and five existing task/execution roles. No staging resources
   or external notification recipients are configured.

   Failure recovery is deliberate: if the active pointer is written but the final
   API enable fails, the controller keeps admission off. An operator must reconcile
   all four roles against that exact manifest, retire old tasks and explicitly enable
   admission before restoring the schedule. It never guesses whether an operator's
   hold should be removed. Provider/catalog changes need fresh source review/build;
   new application images require a matching controller/seed update.

Only after these gates and final CI are clear may deployment proceed: deploy the
dual-061/062/063 binary with Orihime admission/drain OFF to every attester, retire older
tasks, apply forward migrations 062 and 063, verify exact schema/history/invariants, restart and
re-attest all roles, then enable with a valid pricing manifest. Preserve rollback to
the dual-schema binary/admission OFF. Migration 063 validates the two extended ledger
constraints with a five-second lock timeout; lock contention rolls back the migration
and requires a controlled retry. Never drop the schema or revert to a 061-only
binary after applying 062/063. Deliver the signed production-connected APK from its
isolated channel after successful production verification. Store/OTA publication is excluded.

## Production execution records

Verified at 2026-12-10T06:14:11.752Z (UTC).

- lyra-prod-api: `lyra-prod-api:199`, desired/running 2/2
- lyra-prod-worker: `lyra-prod-worker:121`, desired/running 0/0
- lyra-prod-agent-generation: `lyra-prod-agent-generation:3`, desired/running 1/1
- lyra-prod-agent: `lyra-prod-agent:3`, desired/running 1/1
- lyra-prod-account-deletion: `lyra-prod-account-deletion:10`, desired/running 0/0

- Application image: `452284481392.dkr.ecr.ap-northeast-1.amazonaws.com/lyra-prod-api@sha256:50ee510edaea27c018a19bc78dc366182b5ec2daff91cd053d992d12f7b70e7b`
- Pricing controller image: `452284481392.dkr.ecr.ap-northeast-1.amazonaws.com/lyra-prod-api@sha256:6b6d4f85bb23bfb8dbc7af70e77f1855326dc6d26b4f934b41e2d73f33789d43`
- Pricing manifest: `dac05d0a0a0bf7b4b81d026f07fdd7469b78dbccb8ec409bbd0a3553a206ef3f`
- Initial pricing validity ends: 2026-12-12T05:11:29.521Z (UTC)
- Pricing schedule: enabled every six hours, after a successful real controller verification.
- Public API health/readiness: HTTP 200; unauthenticated works request: HTTP 401.
- Main Web index and entry match the immutable application image byte-for-byte.
- Existing 4-page Web was rebuilt from its exact live source f5dd65e2 plus the auth
  change (145fc46e). Only three browser-client literals and the HTML entry reference
  changed; the other 35 files are byte-identical. Its published hashes are verified.
- Mobile Cognito client and callbacks were not modified. Existing Web sessions may
  require reload/sign-in because their browser client changed.

The expanded production migration history was preserved (65 to 67 rows); the general
lineage bridge was not run. The exact 062/063 subset used the candidate's compiled
migration/attestation/invariant modules in one transaction. The same wrapper passed
seven local PostgreSQL 18 tests, including rollback after a synthetic postflight
failure and idempotent replay. Both the wrapper and test hashes are archived.

The pricing controller initially exposed two AWS CLI integration issues: empty ECS
tags and streaming S3 argument handling. Both were corrected with regressions
(33 tests passed) and a real dedicated-role qualification. The final controller
read the seed, all four roles, the reviewed public pricing document and ECB rates
without accessing app secrets. The ordinary editor was kept available throughout.

Historical funding with unknown provenance is not reclassified as free or reduced.
Those credits remain usable for existing Lyra operations but cannot fund Orihime
until their revenue is verified. Initial 50% and known free grants are promotional
capacity; new exact Stripe evidence is written in the existing grant transaction.

APK: https://expo.dev/artifacts/eas/GTlmal_NJqXFW5dbx2i5bUPIYQz7YedjaPiY1im3fnA.apk

APK SHA-256: `76a96ec3633d9727a94f9abce5e7ff079bf4b83ed39cbb41b89c7227853f87a3`.
Signing certificate matches APK 119. Device execution remains unverified.

Durable evidence is retained locally under
`C:\Users\shogo\Lyra\artifacts\orihime-release-20261210\production-final` and
`C:\Users\shogo\Lyra\artifacts\orihime-agent-apk-20261210`.
Feature PR: https://github.com/sh0g0-ikeda/Lyra/pull/285 .
Auth-only follow-up: https://github.com/sh0g0-ikeda/Lyra/pull/286 (Draft).
The auth PR base was retained after automatic approval review rejected retargeting;
its description identifies the exact current-live comparison baseline.
The original dirty workspace was preserved; work was performed in isolated checkouts.
