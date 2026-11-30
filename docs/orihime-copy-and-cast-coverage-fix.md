# Orihime copy and missing-cast investigation

## Authorized scope

Replace the start headline and both explanatory sentences with the supplied シナロウ copy, use シナロウ consistently in the story placeholder, and remove the visible fixed-page notice while retaining the four-page data contract and right-aligned Next button. Update the existing browser expectations; no new unit tests are needed for copy-only wiring.

Investigate why the latest character extraction shows Shiori while omitting Haru. First inspect the exact API request, current deployed revision, authorized episode source and cast response where available. Separate provider omission, evidence rejection, persistence, frontend listing and retry behavior before choosing a fix. Do not guess a character's appearance, relax identity/evidence checks globally, overwrite unrelated production data, or deploy backend changes based on an unconfirmed assumption. Keep diagnostic manuscripts, tokens and operational metadata out of the repository. Prefer the existing API and narrowly scoped read-only diagnostics.

The user has requested a correction of this extraction failure. If a backend correction proves necessary, isolate it from the unrelated dirty primary checkout, add a regression reproducing the confirmed cause, preserve the Unified Spec sections 4 and 6 identity/evidence/persistence guards, and verify the deployment contract before release. Continue independent frontend work while diagnostic inputs or approvals are pending. Preserve story, completed images, shared production behavior and the suspended staging environment.

## Confirmed retry defect

A completed character image batch previously suppressed extraction on every later attempt, including after a script change or incomplete extraction. On an explicit retry, fetch the latest episode version and run the authorized extraction API before creating a missing-only image quote. Resume an active/paused batch without inserting another extraction, preserving its original receipt and already confirmed images. A regression first reproduced the omitted extraction and now verifies extraction precedes the missing-only quote. This retry fix alone does not establish why the provider's first extraction omitted a cast member.

Keep print output as two portrait A4 sides of one sheet: manga on the front (1 upper-right, 2 upper-left, 3 lower-right, 4 lower-left), full vertical script on the back. This change does not alter printer duplex settings or print geometry.
