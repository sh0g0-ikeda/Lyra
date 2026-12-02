# Orihime: print and smartphone receipt refinement

## Purpose and boundaries

Use the existing Orihime checkout and branch to preserve the user's unrelated dirty checkout. Remove page-wide dialogue controls while preserving their saved values, right-align page regeneration, and replace the exhibition print/receipt presentation. Existing manga generation, billing, authentication and ownership rules remain authoritative.

Spec basis: Unified Spec §§2–5 (product, architecture, authentication, image/export tenancy), §8 (safe authored content), §10 (verification). No generation-model change or LLM rewriting is required for screenplay typography.

## Print design

- The physical sheet is A4 portrait on both sides. Manga front uses four portrait cells, with page 1 upper right, 2 upper left, 3 lower right, 4 lower left. Preserve portrait image proportions and maximize the image within each cell.
- Screenplay back uses Japanese vertical writing, a large title at the right, a vertical divider, and two horizontal bands of right-to-left columns like the supplied reference. Fit all authored text into the one back side by reducing font size, never silently clipping it.
- Derive the visible title from a manuscript title heading/first title line, never the internal numbered session name. Do not invent or rewrite a title or screenplay with a model. Avoid duplicating an extracted title in the body; omit a standalone author credit when recognized. Preserve all narrative text and dialogue.
- Escape authored HTML and retain existing safe image URL checks. Wait for images and fonts before measuring/printing.

## Receipt design

### Smartphone download repair (2026-12-02)

A smartphone report exposed a verification gap: tests replaced anchor clicks and
window.open, so they did not follow the new same-origin download endpoint through
its S3 redirect. The latest production receipt contains a composed PDF, but its
actual receiver/download path must be checked separately from API error responses.

The store visit is a required product step: expose only the Apple/Android store
CTAs, never an independent PDF-download control. The rejected independent-link
proposal was not published. Keep each store CTA an ordinary new-tab anchor;
its click queues navigation of the originating tab to the validated PDF URL after
2 seconds. Use a real top-level navigation instead of clicking a hidden download
anchor during the store launch. No installation check is implied.

Sol reviewed this browser-only design. A pending download is dispatched at most
once, including visibilitychange/pageshow/focus catch-up after a native store
suspends timers. Cancel it on receipt hash change or unmount, suppress duplicate
clicks while pending, and permit retry through the same store CTA. Do not claim
completion: explain the delay and returning to the receipt screen. A discarded
browser process cannot be recovered by a timer; store-return retry remains valid.
Preserve capability scope, expiry, screenplay appendix, and exhibition controls.

Spec basis: Unified Spec §§2–5, 8, 10. Only the Web receiver changes; authentication,
storage, jobs and credits keep their existing contracts. Terra owns Delivery.tsx,
its CSS, and the two Orihime browser test files; root owns documentation, integration
and release, and Sol reviews the result. Write failing browser tests before
implementation: both store CTAs open the correct store, no PDF request precedes
the click/delay, real HTTP 302 reaches a different-origin attachment with verified
saved bytes/name, and resume/cancellation/duplicate handling does not repeat it.
Run targeted Playwright, lint/type/build, then the required CI release gates.
Base the isolated fix branch on the published 953ebcb revision and exclude all
unrelated dirty root files.

### Downloaded screenplay appendix (2026-12-02)

The downloaded manga contains its four original image pages followed by one A4
portrait screenplay page, using the same authored title, vertical writing and two
bands as the print back. Physical duplex printing remains exactly two sides.
Sol owns design/review; Terra owns only the end-button placement and browser
regression. Root owns the appendix renderer, receipt integration and validation.
Spec basis: Unified Spec §§2–5, 8 and 10.

Render a bounded, fixed-size PNG in the exhibition browser after fonts are ready;
use native SVG text, never foreignObject or executable manuscript HTML. Reject
overflow rather than omit text. The isolated receipt relay accepts this optional
PNG with the export job ID, verifies existing API ownership first, then downloads
only the validated signed PDF (no redirects, bounded time and 20 MiB input).
Append exactly one A4 page and cap the result at 24 MiB. PNG signature, dimensions
and a 2 MiB JSON body limit are checked before decoding. Store the combined PDF
under the existing private receipts/ prefix, with encryption and expiry. A
capability-scoped download route rechecks expiry before issuing a short-lived
private S3 redirect. No shared database, export job or credit contract changes.
Existing receipts remain compatible. Increase isolated relay timeout/memory for
PDF composition; record actual verification separately from publication.

Move the end button from the header to the bottom right, beside the return button
in the carry-home step. Preserve its availability throughout an active visit,
including the existing confirmation and session cleanup.
The character edit action uses a high-contrast yellow button labelled
「キャラを保存して生成しなおす」, including keyboard focus and a distinct disabled
state. Its save-then-generate behavior and page regeneration remain unchanged.

The local root checkout has unrelated tracked and untracked changes, including
the untracked orihime/ source snapshot. Do not switch or pull this checkout.
Base the scoped PR on the published frontend revision
1d25cda6d8f3848a2d7843fd511f72ee9d10cb83 and include only this change's files.
TDD covers PNG layout/escaping/overflow, owner denial, bounded malformed inputs,
4-to-5-page PDF composition, expiry and legacy receipts, plus end-button geometry.

Remove direct PDF-save controls from the exhibition frontend. A QR opens a login-free receipt page. Two separately labelled Apple/Android logo buttons open the corresponding Lyra store and initiate the manga PDF download irrespective of installation. Explain this actual behavior in the receipt text; never imply that installation can be verified.

The production PDF exporter has been enabled with the user's approval and its existing authorized, bounded artifact flow is reused. Readable QR codes now use the short, five-minute receipt contract in `orihime-readable-qr-design.md`. Never put the exhibition access token or a privileged upload credential in the QR/browser bundle, or make the private image bucket public. The isolated relay retains owner-checked creation, capability-scoped public receipt and explicit expiry.

## Delegation and validation

Delegate only print.ts, a screenplay parser helper, and corresponding print unit tests to a bounded worker. Delegate read-only investigation of current export wiring separately. Root owns UI, receipt integration, browser tests, review and deployment.

Test title extraction, RTL print positions, Japanese vertical writing and measured overflow, hostile HTML/URLs, unchanged hidden dialogue values, right-aligned regeneration, both store buttons with PDF download, invalid/expired receipt links, and absence of a direct save button. Run targeted offline unit tests and GitHub CI build/browser verification; do not retry local verification operations that automatic review already rejected for external telemetry. Inspect rendered print output before releasing. Publish only the verified artifact and invalidate all frontend paths.
