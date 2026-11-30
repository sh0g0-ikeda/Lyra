# Character autofill completeness and appearance classification

## Purpose and baseline

Resolve initial cast omissions and appearance/type inconsistencies in shared backend character extraction, rather than repairing a single saved roster or relying on a browser retry. The already published Orihime frontend is commit `44fbbcfd7b044f24323712324afa79f569adde73`; keep its UI and duplex print behavior. The primary checkout has unrelated user edits and must not be switched, reset or included. Work in the isolated Orihime source, compare affected modules with the current production image before selecting the backend patch baseline, and create a separate scoped backend fix branch/PR.

Spec basis: Unified Spec §§3–6 (service/provider/repository boundaries, ownership, persistence and external jobs), §§8–10 (grounded output, availability and verification), plus the StoryAI sub-spec. Do not change applied migrations, authentication, credit calculation, image jobs or existing user data as a substitute for a general correction. The suspended staging environment remains suspended.

## Investigation and intended invariants

Trace provider output, identity/evidence admission, reconciliation and repository skips separately. Establish reproducible failures before behavior changes. Audit the continuous source/name evidence merge, coverage reconciliation, nullable type handling and the nonhuman generation defaults. Treat the manuscript as untrusted data; do not loosen literal evidence or single-character ownership guards globally.

The result must not silently claim complete cast extraction while a grounded, explicitly named screenplay speaker has been omitted or left unsavable. Corrected second-pass evidence must be able to repair rejected first-pass identity evidence. Appearance/type handling must preserve the explicitly described body and clothing, including a human-shaped ghost, without inventing a dragon or other unspecified anatomy. Preserve unknown genuinely ambiguous facts rather than inventing them. Bound model work and fail with a stable actionable error if reconciliation cannot produce a complete validated result; avoid partial persistence before final validation.

Keep current ownership/version locking and existing entity/reference preservation. Use additive internal diagnostics with counts/reason codes only; never log manuscripts, model responses, names or credentials. No image generation or credit changes are required for diagnosis.

## Execution and verification

Write regression tests first for confirmed omission/classification/default paths, including initial missing speaker, corrected name evidence, negative dialogue, multiple subjects, unnamed/hypothetical characters and genuinely nonhuman bodies. Then implement the smallest service/domain/provider correction. Review code against the exact deployed modules and preserve all unrelated API/worker/frontend files in the release image.

Run targeted tests, backend build and the repository's CI release gates. Validate the full extraction workflow from a fresh unsaved roster using both synthetic scripts and the authorized reported manuscript without mutating the user's existing work. Deploy a pinned image with rollback to the observed production revision, then verify runtime health, first-run extraction, persistence, existing characters/references and credits. Save operational identifiers and manuscript diagnostics only under ignored private artifacts.

## Delegation

The integration owner retains implementation, security decisions and all production operations. Bounded read-only side tasks: (1) independently trace extraction admission/reconciliation failure modes and propose minimal regressions; (2) inspect nonhuman appearance defaults and existing release workflows for a safe narrowly scoped patch path. Delegates may not modify files, access secrets, run live API calls or deploy. Their findings require review before integration.

After the read-only review, the neutral entity-reference prompt builder/compiler and their two unit-test files were delegated as a disjoint write packet. The integration owner reviewed those edits, owns all extraction/persistence changes and all release operations.

## Confirmed defects and correction

Regression tests reproduce a second pass failing to replace an invalid first-pass `name_quote`, mixed entity types collapsing to null and disappearing during save, an entirely unsupported empty nonhuman row being admitted, and missing mandatory speakers never being checked. Both provider prompts now share the same identity policy. Deceased human characters explicitly depicted as people use the human appearance editor; explicitly authored nonhuman species preserve their supplied form. Source/name/trait ownership rules remain independent of dialogue negation.

Line-start named Japanese screenplay labels establish a conservative mandatory roster. Unnamed roles, narration, prose attribution, numeric list prefixes and combined speakers do not become mandatory identities. This does not claim exhaustive name recognition for arbitrary prose or parenthesized/colon speaker formats; the semantic extractor and original independent reconciliation still handle those formats. The existing 30-character provider limit is enforced without silent truncation.

Every mandatory speaker must have a grounded name and resolved type. If the existing two passes leave gaps, one targeted reconciliation can repair only those identities. Corrected literal name evidence can replace a rejected initial quote. Grounded explicit nonhuman evidence cannot be overwritten by a weaker human label, and genuinely conflicting source assertions remain incomplete. An unresolved mandatory roster raises `CHARACTER_AUTOFILL_INCOMPLETE` (503) before save. The repository also checks mandatory names inside its existing transaction, so alias/object conflicts or skipped required names roll back every insertion. Legacy optional unknown prose identities retain their nullable-type/skip contract.

The image prompt builder/compiler no longer frames an unspecified nonhuman form as a creature. It preserves supplied human-shaped silhouettes and clothing and prohibits inventing species or animal anatomy. An explicitly supplied nonhuman `base_form` retains the established form path. Compiler metadata advances to `entity_ref_v3` so changed prompts are identifiable.

## Release isolation

Build against a digest-pinned current production image using `ops/character-autofill/Dockerfile.patch`. Copy only the eight changed/new compiled backend modules. Do not replace public assets, worker entrypoints, migrations, dependencies or runtime configuration. The API and generation worker currently share the same immutable base; re-check that assumption before deployment. Compare complete dist/public/migration file fingerprints before and after the patch and permit only the exact module allowlist. Run `runtime-proof.mjs` inside the candidate native ARM64/nonroot image with networking disabled, including native image decoding, compiled cast recovery/incomplete-result guards and neutral prompt rendering. Run CI and database rollback regression before rollout, preserve service counts, and verify live first-run extraction with new empty test rosters. The user's existing work must remain unchanged by live evaluation.

If the existing build service cannot accept a job, the exact-source GitHub artifact workflow can compile and stage the same eight files without cloud credentials. `assemble-patch.py` verifies the artifact checksums/source, the digest-pinned baseline manifest/config and its ARM64/nonroot identity, then appends a single deterministic tar layer with only those files. It verifies a round-trip allowlist and preserves the baseline runtime configuration, public assets, dependencies and all existing layers. Only revision/creation provenance and the new layer history differ. Upload the verified config/layer with the registry APIs, then run the candidate in an isolated ARM Fargate task with application HTTP/fetch blocked and every patched module hash checked before service rollout. No registry credentials or private base image are transferred to GitHub. The existing Docker build route remains available when the build service is operational.
