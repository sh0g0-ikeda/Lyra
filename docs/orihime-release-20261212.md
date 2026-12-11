# Orihime production release and internal APK — 2026-12-12

## Result

The application and all five production service definitions use source `f86d89bdcc8735b138499ff6f5c72a40188f887f`.
The pricing controller uses `de5df1df83f950d2a2bb77cfb1887796a4ae9db1`.
Final live verification passed at 2026-12-11T16:26:40.312Z. Orihime admission and the six-hour verified pricing refresh are enabled.
The existing authentication, billing, storage, task roles, networking and scaling configuration were preserved.

Signed internal Android APK **1.0.15 (122)** passed verification. No store submission, store rollout, OTA publication or PR merge was performed.
Physical-device execution and a real customer's complete creative/provider workflow were not tested.

## Immutable identity

| Item | Identity |
| --- | --- |
| Application image | `452284481392.dkr.ecr.ap-northeast-1.amazonaws.com/lyra-prod-api@sha256:58aa65d823e793ece9dab24a781ee36558ef814fc7f97de895440943bae3c2ea` |
| Controller image | `452284481392.dkr.ecr.ap-northeast-1.amazonaws.com/lyra-prod-api@sha256:5fef1e6a4bfe9413fdeabade2ff6172225368a6ef196787cd1a73324c39b38cd` |
| Server production files | `289491ef6cdb80f77846b170d10e6002b6013fe25375a54338f1b22d45fae608` |
| Mobile production files | `41b7aa4fba22125610360bbefd44256caaa16a888082ba47f2c6f3e538dd4920` |
| Migration 065 SHA-256 | `d4e8269d823885c5078186c6db4ad9777ea8d297ee7159abd5c00f035c152599` |
| Pricing identity | `187210df483bfe65b692a0a660d3dd74baef1a8e8b8308a353cfd8d62102eadc` |
| APK SHA-256 | `82bae136e044e2a270b395f3d91abf221b83d3d69647b1b6b327f85bbb3633e5` |

The pricing-only follow-up changes its frozen source binding. It does not change application/Mobile production bytes, tariffs or the model catalog. Release documentation does not change either deployed image.

## Current store compatibility

Official store API checks established iOS 1.0.15 build 49 READY_FOR_SALE/VALID and Android 1.0.15 versionCode 117, production completed.
The current production OTA runtime is 1.0.14 and does not apply to those runtime-1.0.15 clients. The APK's separate internal channel has no update groups.

Two independent fresh PostgreSQL 18 rounds each passed **24/24**, failure 0, skip 0, against unchanged released client code: Mobile 1.0.14 8/8, current-store Mobile 1.0.15 8/8, APK 119 3/3 and APK 120 5/5.
The ordinary clients each made 47 real Hono/auth/service/repository requests. Coverage includes session/balance, works and editor reads/edits, quote/accept/cancel/refund, strict chat contracts, reset/retired-room handling and old notification IDs.
Provider, queue and storage adapters were substituted. Store binaries themselves were not extracted; archived source integrity was verified against Git, including 229 files per ordinary client and the current store-fix source tree.

## Verification

- Application CI [#793](https://github.com/sh0g0-ikeda/Lyra/actions/runs/48802613418) and controller CI [#794](https://github.com/sh0g0-ikeda/Lyra/actions/runs/48808996905) passed verify and mobile-verify.
- Application CI: Vitest 5,542 passed (29 skipped), PG18 integration 1,070 passed, Bun 1.4.2 5,682 passed / 0 failed, Mobile 1,577 passed, Web 18 passed, Playwright 106 passed. Contract freshness, type/lint/build, Android/iOS static exports and DB checks passed.
- Pricing controller unit/regression tests: 33/33 passed.
- Actual production-lineage rehearsal: PostgreSQL 18.3, production44_expanded_pg18_v1, 68 historical filenames through 064 to 69 through 065; exact new schema and 78 invariants passed. Replay applied nothing. Forced post-apply failure rolled DDL/history fully back. Helper tests and cutover guards cover owned-pool lifetime, read/write transaction ownership, source hashes, scaling races and unchanged financial audit fingerprints.
- Production passed **78 invariants**, backend-only **88 checks** and new-mobile **101 checks**, zero violations. All live roles restarted after 065 and all four provider-capable role configurations attested the retirement schema and pricing manifest.
- Public health/readiness returned 200 and authenticated endpoints rejected anonymous requests with 401. Both real Cognito browser pages showed Email address / Next and Google sign-in. No credentials were submitted.
- Current live tasks had zero runtime/shutdown failures and API 5xx was zero. The full deployment window retained three failure events: two retired pre-065 definitions refused startup before their worker-loop started, plus one compatible but retired worker exited nonzero 324ms after ECS initiated its replacement. The raw aggregate remains failed; a separate classification receipt accepts these known stopped-task events and records zero unclassified/current-task failures. No events were deleted or re-labelled as successful execution.

## Cutover and persistence

The release froze pricing refresh, drained both legacy and v2 chat admission, deployed the new API/ordinary roles with all chat flags off, retired old dedicated workers, and proved no active agent work or queue messages remained.
Only 065 was applied in one transaction with bounded locks and in-transaction schema/invariant checks. Fresh post-065 checks confirmed unchanged reservation/allocation audit fingerprints before enabling compatible runtimes.
All roles then received the same verified pricing configuration. The active S3 pointer used ETag compare-and-swap only after all role checks; API admission was enabled last. A real pricing-refresh run succeeded before restoring the six-hour schedule.
Pre-existing uncertain provider-cost audit holds were retained without settlement, refund or balance rewrites. A chat linked to an unsettled hold remains subject to the existing reset guard until reconciliation.

Restoring desired=1 together with a new task definition briefly allowed ECS's rolling scheduler to attempt the two old definitions. Their attestation failed before job claim/provider processing. Future dedicated-worker scale-up must first stabilize the new definition at desired=0, then restore desired=1. Controlled shutdown can still produce exit 1 / RUNTIME_FAILED; making AgentWorkerLoop.stop single-flight/idempotent remains a follow-up. Its detailed exception cause is inferred from shutdown timing and code, not an emitted exception stack. Current healthy workers were not restarted merely to change that diagnostic behavior.

Rollback to a pre-065 binary is unsafe. Recovery must use a retirement-aware binary or close chat admission; do not drop the schema or restore old conversation visibility.

## APK verification and evidence

The actual EAS archive matched **268** allowed mobile/native/shared files. It excluded server code, tests, secrets and unrelated workspace files.
The APK has package com.lyra.mobile, version 1.0.15/code 122, release signature matching prior internal APKs, debuggable=false, the isolated work-chat-agent-apk-20261209 channel, Hermes, production API/Cognito, new reply/choice/reset code, selected-choice color, the supplied avatar and native Downloads module. Staging/smoke connections were absent.

Feature PR: [#289](https://github.com/sh0g0-ikeda/Lyra/pull/289). Pricing/release record: [#290](https://github.com/sh0g0-ikeda/Lyra/pull/290). Both remain Draft.
Detailed local receipts are retained under the task's .tmp/orihime-story-release and artifacts/orihime-story-release-20261212 directories. The primary checkout's unrelated dirty work was preserved; test-only containers were removed and the existing local database was retained.
