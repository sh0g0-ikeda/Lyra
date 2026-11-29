# Interactive Orihime stardust

## Scope and behavior

Increase the visible gold, white and lavender stardust over the existing nebula. The current page is mostly static; this change adds slow twinkling, a few larger four-point glints, pointer proximity illumination, soft repulsion followed by return, and a short fading dust trail. Keep every existing control, generation API, screen transition and image unchanged. This is the presentation layer under Unified Spec sections 2, 3 and 10; it does not change backend, credits, storage or receipt infrastructure.

The star-shape refinement retains approximately 30 percent of the former cross-shaped stars, rounded to a whole particle and distributed across their original positions. Replace the others with small round particles, preserving the total count, positions, colors and interaction. Apply the same retention ratio to cross-shaped particles in the cursor trail. The supplied logo and other authored artwork remain unchanged.

Use a fixed, aria-hidden canvas behind content, above the nebula, with pointer-events:none. Opaque forms, cards, artwork, QR white areas and dialogs remain above the effect. No pointer coordinates are stored or transmitted. Do not modify the separate white print document. Share the decoration between the studio and receipt screen without introducing a new visitor-facing control.

## Implementation boundaries

`stardustField.ts` owns deterministic viewport-sized seeds, bounded density and the proximity/return calculation. `Stardust.tsx` owns the canvas, cached glow sprites, pointer listeners and animation lifecycle. Cap the particle count and pixel ratio; limit animation to about 30 frames per second. Use mutable canvas state rather than React renders for each pointer/frame. Pause when hidden; remove listeners and cancel animation on unmount. Reduced-motion and coarse-pointer screens receive a static dense field. Rebuild the viewport field on resize and resume gracefully if a 2D context is unavailable.

Write meaningful physics tests first: nearby particles brighten and move away, exact overlap remains finite, distant particles are unaffected, return settles, and large elapsed steps remain bounded. Extend the existing browser workflow to check actual canvas drawing, pointer response, static reduced-motion pixels, viewport sizing and click-through. Keep the existing generation, print and QR regressions. Build and browser checks run in CI; the local telemetry-related browser/build restrictions remain in place. Use the existing isolated branch and reviewed publication process. The user has already approved publication and the disclosed telemetry possibility; no additional confirmation is needed for this continuation.
