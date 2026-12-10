# OrihimeAI implementation and release verification — 2026-12-10/11

## Feedback release — 2026-12-11 JST

Application source `b2420b0cc0c4e183b8b89d3200fb75db6c3be683` is deployed,
OrihimeAI admission is enabled, and APK 1.0.15 (121) is built and verified.
This section supersedes the pricing and availability statements in the initial
release record below. Earlier evidence remains historical evidence.

The update fixes credit charging when historical sale evidence is absent, uses
a 15% API-cost conversion margin, and adds the opt-in 100-credit gauge policy
(one credit per percentage point). Existing/free credits can fund the gauge;
historical funding classifications, remaining monetary cost caps and reservations
are retained. There is no account-specific 872-credit exception or balance rewrite.
Released clients retain their strict 10-credit/10%-per-credit response contract;
new clients explicitly request `budget_policy=2`. New runs pin the policy version,
and preexisting runs default to version 1.

Mobile changes include plain assistant text, four story directions with a free-text
reply, distinct left/right message colors, the supplied circular portrait, animated
typing dots, a composer above the tab bar, and a ChatGPT-style circular stop control
with a dark square. The stop control replaces send, including immediately after a
run is returned and before polling catches up. Balance is shown inside settings.
Names and the tab label use OrihimeAI.

Character-image adoption replaces the active reference set with one image; undo
retains the previous set. Editor operations expose their actual input schemas to
the agent, including story autofill, and bounded invalid-read/proposal recovery
uses current context without silently retargeting a write. Historical failures
included CONFIGURATION_ERROR and NOT_FOUND; the old logs did not retain enough
provider detail to prove every original cause. Reproducible validation/recovery
paths were fixed and bounded diagnostics were added without logging conversations
or images.

### Verification

The final implementation CI passed:
[run 48566746683](https://github.com/sh0g0-ikeda/Lyra/actions/runs/48566746683).
It includes 5,481 Vitest tests (29 profile-specific skips), all 1,058 PostgreSQL
18.3 integration tests, 5,621 Linux Bun 1.4.2 tests, 1,559 Mobile tests in 227 suites,
18 Web tests, and 106 Playwright checks (five existing feature-flag skips).
Backend/Web builds, lint, API contracts, both native bundle exports, 78 database
invariants and Expo doctor (20/20) passed. The local Windows Bun timeout was not
counted as a pass; the required Linux entrypoint passed on the final source.

Two separately recorded audits against the final server and Mobile source each
passed 22/22 with zero skips: unchanged 1.0.14 and 1.0.15 editor clients (eight
checks each), APK 119 (two), and APK 120 chat/wallet (four). They use fresh synthetic
PostgreSQL data and the real Hono/auth/service/repository paths. Provider, queue
and storage adapters are substituted. Evidence is in
`.tmp/feedback-compatibility-final-1-attempt3/receipt.json` and
`.tmp/feedback-compatibility-final-2-attempt2/receipt.json`; earlier failed attempts
remain preserved and are not counted.

- Server source digest: `df0540b3d5fdda5eeed1810392f7d9267085274fbf27843deafec41726180785`.
- Mobile source digest: `cba2d70e54139734ddd0cc3bc0c1636478bc798f8a24ad5a080927606cb4d434`.
- Application image digest: `sha256:248ea4728339fa82c922b68aeca665fa4990b3fbefc0817a0a963c5470d157df`.
- Pricing controller digest: `sha256:5e397ed13a0f906074a8480ca1ae5a00eb329a75a5aedeff15033a8ad909ea84`.
- Active pricing identity: `8fb6af3b866ed514e33464e770157eef98273b78280d91f808e093de53fa8195`.

### Production rollout and recovery boundary

Pricing refresh was paused and new agent admission drained. The dual-compatible
application was deployed on schema 063, with all previous service tasks retired.
Migration 064 then committed atomically, moving production history from 67 to 68
entries; all 78 invariants passed before and after. No existing funding lot or
reservation values were rewritten. The post-migration checker passed backend-only
88 and new-mobile 101 checks. Four fresh runtime probes confirmed policy v2 and
the 1,500-basis-point margin.

The pricing manifest deployments restarted and retired all four provider-capable
roles after 064. A separate duplicate force deployment was unnecessary. The
controller image, application image and seed digest were updated together, and
the active pointer was changed using an ETag comparison. Admission was enabled
only after the role checks. The controller qualification and one-shot refresh
passed; its six-hour schedule is enabled.

Final definitions are API 203, generation 123, agent-generation 5, agent 5,
account-deletion 11 (kept at zero), and pricing-refresh 3. All five services are
stable with the intended application image; all running application tasks started
after the migration. Health/readiness returned the expected JSON with HTTP 200.
Ordinary work and both old/new wallet endpoints still require authentication
(HTTP 401 without credentials). The released Mobile Cognito client and separate
Web client remain configured. Staging services remain at zero; no staging resource
was started.

After 064, the pre-feedback binary cannot be used as a simple rollback because its
schema attestation does not recognize 064. Recovery must use a dual-compatible
image or disable/drain agent admission while preserving the ordinary editor. Do
not remove the migration/history or remint existing balances. Operator-only rollout
receipts and the final verification are under `.tmp/feedback-release/`.

### APK

[Download APK 1.0.15 (121)](https://expo.dev/artifacts/eas/bfvJ2E-wL4dN1qzu06Bu27Z0W6EYDTvFBCgmf1Kx24I.apk).
EAS build `12f6b502-245b-4d23-b82f-2266159063f6` matches the implementation source.
The upload archive contained 266 verified Mobile/shared-image files and excluded
server sources and secrets. The APK package is `com.lyra.mobile`; its signature
matches APK 120, and production Mobile API/Cognito, Hermes content, supplied
portrait asset hash and new feature strings were verified. The internal channel
`work-chat-agent-apk-20261209` has no OTA update groups at verification time.

APK SHA-256: `4d7893e31019698001c0d107ac48c0ae81d4c5c7b69370da0cbf1fc2203ff103`.
The APK and verification receipts are saved in
`C:/Users/shogo/Lyra/artifacts/orihimeai-feedback-20261211/`.
No physical-device installation or complete live-provider creative session is
claimed. No store submission, OTA publication or PR merge was performed.

## Initial release record — 2026-12-10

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
