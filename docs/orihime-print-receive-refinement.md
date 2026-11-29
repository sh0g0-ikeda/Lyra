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

Remove direct PDF-save controls from the exhibition frontend. A QR opens a login-free receipt page. Two separately labelled Apple/Android logo buttons open the corresponding Lyra store and initiate the manga PDF download irrespective of installation. Explain this actual behavior in the receipt text; never imply that installation can be verified.

The production PDF exporter has been enabled with the user's approval and its existing authorized, bounded artifact flow is reused. Readable QR codes now use the short, five-minute receipt contract in `orihime-readable-qr-design.md`. Never put the exhibition access token or a privileged upload credential in the QR/browser bundle, or make the private image bucket public. The isolated relay retains owner-checked creation, capability-scoped public receipt and explicit expiry.

## Delegation and validation

Delegate only print.ts, a screenplay parser helper, and corresponding print unit tests to a bounded worker. Delegate read-only investigation of current export wiring separately. Root owns UI, receipt integration, browser tests, review and deployment.

Test title extraction, RTL print positions, Japanese vertical writing and measured overflow, hostile HTML/URLs, unchanged hidden dialogue values, right-aligned regeneration, both store buttons with PDF download, invalid/expired receipt links, and absence of a direct save button. Run targeted offline unit tests and GitHub CI build/browser verification; do not retry local verification operations that automatic review already rejected for external telemetry. Inspect rendered print output before releasing. Publish only the verified artifact and invalidate all frontend paths.
