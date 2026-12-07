# Mobile/Web editor refresh — 2026-12-07

## Design and compatibility

Implement the user's library, story, character, page, reader, billing and guide UI requests on both frontends. Keep hidden scene/workspace capabilities intact. Use existing authenticated, scoped APIs and quote admission; do not deploy backend, publish OTA updates, or submit stores. Deliver an internal production-connected Android APK and reviewable PR.

Basis: Unified Spec §§2–8 (work creation, explicit latest confirmed references, generation jobs, credits, input safety) and §10 verification; StoryAI §§3–6 for script/autofill persistence. Affected layers are Mobile/Web, with a minimal compatible reference-selection fix only if owning-source evidence requires it. No schema or billing contract change is intended.

Library selection must retain dirty guards and only flatten a verified one-shot entry. Estimate saves the exact submitted story revision. Character/page automation must preserve scope, cancellation, duplicate-admission protection and stop on failure. Paid operations require sufficient current quotes; insufficient quotes offer credits/plans. Preview completion confirms only the newly generated image, and latest confirmed reference wins. Hidden inputs keep persisted values unless the user expressly requires default character state for page generation.

Tests: write meaningful regression tests before workflow changes, observe expected failure, then run targeted tests, mobile typecheck/lint/test/contract/mojibake/Android export, web lint/build and authenticated Playwright smoke, backend Vitest/Bun/build and DB migration/invariants when available. Presentational removals and labels use existing component/flow tests and rendered checks rather than tests mirroring wording.

Delegation: Sol owns the disjoint Web frontend implementation and independent review of consequential workflow decisions; Terra owns Mobile character editing and image-modal fixes. Parent owns Mobile navigation/story/pages/account/shared quotes, integration, final checks, Git and EAS. No worker owns locks or secrets, and workers must preserve other edits.

Baseline: root checkout has unrelated tracked modifications/deletions and untracked artifacts. It remains untouched. Current remote main diverges from the deployed product work; this clean worktree starts at mobile 1.0.13 `ed68a0a6` and merges Web `601c30e5`. PR comparison is mobile-oneshot. No existing dirty paths are included.

## Implemented decisions and verification

- Free extraction/planning completes before pricing its actual missing image targets. Only a fresh affordable quote offers image continuation; declining retains the free result. No text operation is repeated or charged.
- Single image previews confirm only the just-accepted local job in the same scope/revision. Historic completed jobs are display-only. Batch generation keeps server auto-confirm and existing request-key reconciliation.
- A visited character editor stays mounted but inaccessible while another step/tab is active. Its accepted job can finish confirmation after navigation; changing the workflow scope unmounts the old editor. Lifecycle regression tests passed (19).
- A continuation prompt always requires an explicit Yes, even if a caller also requests automatic start. No, dismissal, and repeated Yes taps cannot cause an unapproved or duplicate paid admission.
- Page autofill explicitly resets saved starting states to defaults, with the existing episode revision check, only after the user starts the action. Merely hiding/viewing fields never writes data.
- Backend compatibility: released clients retain the original DELETE behavior. New Mobile/Web GET and DELETE requests opt in with latest_confirmed_only=true. Only opted-in deletion clears the primary instead of reviving history. A legacy GET maps a primary-less historical gallery to the existing empty-reference response without changing stored history or named-state provenance; opted-in GET returns full history. Response fields, ownership, retention protections and DB schema remain unchanged. Roll out the backend before the new clients.
- Mobile: explicit-consent, dismissal, double-tap, editor lifecycle and GET/DELETE contract regressions cover personal and organization scopes. The full verification result for the final commit is tracked on PR #280. Production-config Android export includes the Scenarii icon.
- Backend: the baseline 4,132 unit tests and build passed. Compatibility-focused tests (97), backend build and API inventory also passed. Existing migrations 001–058 and 71 deployment invariants passed on isolated PostgreSQL16/18; new legacy/opt-in atomicity integration cases run in CI on both versions.
- Web: single/batch paid admission uses explicit quote review and fresh scoped balance. Targeted 9 unit tests, all 107 browser tests (106 in the full run plus the one updated-label recheck) (including organization cases), lint and production build passed. Updated screen selectors retain dirty-draft, scoped-balance, idempotency and no-write protections. The final combined GitHub CI result is tracked on PR #280. Single-page and missing-page batch actions share quote review; color changes require a new quote and current balance, and ambiguous acceptance retains the original request key for reconciliation.

The APK configuration uses `production-apk` with the isolated `ui-refresh-apk-20261207` channel. This work does not deploy Web/backend, publish production OTA, or submit stores. Physical Android safe-area/save/share verification remains a device check.

The user explicitly authorized the Expo EAS source/assets upload. The first build
(versionCode 110, 192c9110) was cancelled before delivery so this compatibility
refinement can be included. The replacement build and final CI are linked on
PR #280. The allowlisted `.easignore` excludes server code, docs, tests and secrets.
