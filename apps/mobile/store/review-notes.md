# Lyra Mobile 1.0.15 store review notes

<!-- Spec basis: Lyra Unified Spec v4 sections 2, 4, 6, 7, and 8. This document records review behavior only; it does not change the product contract. -->

## Submission snapshot

- Release version: 1.0.15. Current build and submission outcomes are recorded in PR #284.
- Fix source: `af64a0474faecbe140a94af7759f5bbd3df46704`.
- The previous iOS 1.0.14 build 48 review submission was withdrawn on December 8,
  2026 after discovering the missing Situation editor. Do not resubmit build 48.
- The existing Android production version 1.0.14 (116), APK 115 and iOS TestFlight
  48 received the matching-runtime Situation fix through their update channels.
  Older native runtime versions are excluded.
- The new store binaries must contain the same fix and use marketing/runtime
  version 1.0.15. No backend, Web, API, DB or native-module change is part of this repair.
- Eight unique phone screenshots have been replaced: iPhone source images 1–4
  in the required medium and optional large/Face ID display sizes, and Android
  source images 5–8 in order. English uses the same new phone images. Existing
  iPad screenshots are retained. Japanese and English store descriptions and
  search metadata have been saved.

Review contact names, phone numbers, and demo credentials remain only in each
store's secure Review Information fields. Do not add them to this repository.

## Product scope

Lyra is an authenticated manga creation editor. A user can create a one-shot or
series, enter an episode story, prepare character references, edit page and
panel instructions, and generate color or monochrome manga page images. The
editable inputs include panel order and role, assigned characters, situation,
composition, camera, and dialogue. Generated page output is a
flattened image; the app does not claim layer editing of that image.

Generated page images can be saved to the device. The manga reader also has an
episode-level **Save as PDF** action. The separate selected-page PDF/ZIP section
is disabled in the production build and must not be used as a review path.

The visible interface can switch between Japanese and English from the Account
screen. Organization workspace management, scene editing, and StoryAI episode
improvement are not part of the 1.0.15 public mobile review workflow.

## Suggested review flow

1. Sign in with the demo account supplied in the store's secure Review
   Information. An account and sign-in are required to use Lyra.
2. Open the manga workflow and create or select a one-shot or series.
3. Enter an episode story. The visible AI actions can extract character details
   and states and can prepare page and panel content from the saved story.
4. Open Characters. Generate a character image or import a supported image.
   The accepted generated or imported image is automatically confirmed for use
   as a manga-page reference; there is no separate manual candidate-selection
   step in this flow.
5. Open Pages. Open Situation and review or edit the situation text, panel role,
   and size. Art-style notes, composition, camera, and dialogue remain editable.
   Background and time inputs remain hidden; saved background data is retained.
6. Choose color or monochrome in the generation quote, review the required
   credit amount, confirm, and generate the manga page image.
7. Save an individual generated page image, or open the manga reader and use
   **Save as PDF** to create and save an episode PDF.
8. Open Account to switch between Japanese and English, manage eligible store
   purchases or subscriptions, review legal links, or start account deletion.

Before submission, the secure demo account should have enough credits to reach
the chargeable character-image, import-analysis, and page-image generation
paths. No specific price or credit quantity is asserted in these notes because
the current catalog and quote are provided at runtime.

## AI processing and user-generated content

Users can enter story text and import their own character reference images.
Before a visible AI action sends entered story settings or an imported or
selected character image for processing, the confirmation message identifies
OpenAI as the AI-processing recipient and asks the user to continue.

Visible AI-generated image previews provide a **Report AI-generated content**
action. The user reviews and confirms before a report is submitted. The Account
experience links to the Terms of Use, Privacy Policy, support, and account
deletion information.

## Credits and billing

AI character-image generation, analysis of an imported character image, and
manga page-image generation use credits. The app obtains the current quote and
shows the required amount before the user confirms the operation. Under the
current server contract, text-only AI operations do not use credits.

Personal users can purchase eligible subscriptions and credit packs through
Apple In-App Purchase on iOS and Google Play Billing on Android. The app shows
only products returned by the Lyra server for the current platform. The final
localized price and subscription terms are shown by Apple or Google before
purchase; these notes do not assert a fixed price.

Lyra verifies every purchase or restore with the platform on its server before
updating the account entitlement or credit balance. Repeating verification does
not grant the same purchase twice, and a browser return URL is never accepted as
proof of payment.

Existing platform subscriptions can open the official Apple or Google Play
subscription-management settings. Account deletion does not cancel a store
subscription automatically; the deletion flow explains that the user must
manage it in the relevant store. Organization and enterprise billing remains
managed outside the public mobile workflow.

## Account deletion

Open **Account > Delete account**. Lyra requires Cognito reauthentication and
then displays a preflight summary of deletion effects, including personal data,
active personal subscriptions, confirmed personal assets, and any sole-owner
organization blocker associated with the account.

If the account is the only owner of an organization, deletion is blocked until
ownership is transferred or the organization is otherwise resolved. Active
personal jobs can also block deletion until they finish or are cancelled. The
user must acknowledge the displayed effects and enter `DELETE` before deletion
starts. The flow separately explains that Apple or Google subscriptions must be
managed in the platform store.

## Privacy and support

- Privacy policy: https://app.lyra-editor.com/privacy.html
- English privacy policy: https://app.lyra-editor.com/privacy-en.html
- Privacy choices and deletion: https://app.lyra-editor.com/account-deletion.html
- Terms of Use: https://app.lyra-editor.com/terms.html
- English Terms of Use: https://app.lyra-editor.com/terms-en.html
- Support: https://app.lyra-editor.com/support.html
- English support: https://app.lyra-editor.com/support-en.html
- Contact: lyra.japan.official@gmail.com

The live marketing and support destinations already confirmed by the release
operator may remain in the store listing. This file intentionally contains no
reviewer name, phone number, password, one-time code, or other credential.
