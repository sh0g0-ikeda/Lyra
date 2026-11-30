# Orihime star theme and separate takeaway step

## Scope and design direction

Add a sixth step, `持ち帰り`, reached from the existing manga editor through a `完成` button after all four page images exist. Keep the editor's generation, regeneration, page/panel layout, character controls and overall positioning. Print/QR move together into step 6. Returning to editing, reloading step 6, PDF retry/resumption, and ending a visit must retain their existing safety properties. Main Lyra backend, ownership, credits and delivery infrastructure are unchanged.

Use the supplied logo and mood board as the visual authority: lavender #D9C7FF, violet #8F6BFF, space black #0B0814, gold #E6C27C and off-white #FFFDF8. Build a star-filled, dark celestial exhibition interface with fine gold lines, orbital arcs, restrained nebula texture, and a clear serif/sans typography split. The explicit request for ornate game-like character cards takes precedence over generic minimalism. Do not introduce invented rarity, ratings, prices, features or marketing claims.

Character cards are the decorative focus: layered gold frames, constellation/corner ornaments, violet glow, a large untinted full-body image and a clear nameplate. Preserve existing selection and zoom buttons, names and image containment. Decorative layers must not intercept pointers or obscure images/text. Selected and keyboard-focus states remain distinct. Named-state cards share the same visual family.

Keep readable dark form surfaces and labels, clear button hierarchy and semantic native controls. Preserve the right-to-left horizontally scrolling manga strip, selected panel highlight, existing labels and right-aligned page regeneration. Keep the actual print HTML white, A4 portrait and exactly two physical pages; do not apply the cosmic theme to print data. The receipt QR retains its white quiet zone and large black/white rendering. Support desktop, narrow screens and reduced motion.

## Assets and boundaries

Use the user-provided logo as the actual site image without rewriting it. Root retrieves the supplied file and owns any generated background asset, asset provenance, optimization and deployment. Assets are bundled under the isolated Orihime public directory; do not introduce remote font/image requests into visitor flows.

Spec basis: Unified Spec product boundary, architecture, authentication/authorization, persistence/tenancy, safe output and verification. Continue the existing isolated Orihime branch; the original checkout's unrelated dirty changes are not part of this work.

## Work ownership and verification

Delegate `OrihimeStudio.tsx` to one bounded worker for step 6, the logo hooks and decorative card markup. Delegate a new `characterCards.css` to a disjoint worker for the ornate card skin. Root owns the global theme, assets, browser regression tests, review, integration and publication. Workers must not change API/worker/print/PDF logic or run production operations.

The navigation/section move is UI wiring, so validate it with the existing end-to-end workflow rather than extracting a test-only state machine. Add browser expectations before integration: print/QR absent from editing; `完成` leads to step 6; returning and reloading work; queued PDF retry remains one admission; ending removes visit/cache state. Preserve all prior generation/edit/print/receive checks. Run targeted offline unit tests and CI lint/build/browser checks. Local build/browser operations previously rejected for ambient telemetry remain off limits.

Capture actual desktop start, character cards, editing, step 6 and narrow-screen/focus/reduced-motion states. Inspect rendered output and correct contrast, clipping, pointer interception or unintended layout changes. Publish only the verified frontend artifact, then invalidate and compare public files with the build.
