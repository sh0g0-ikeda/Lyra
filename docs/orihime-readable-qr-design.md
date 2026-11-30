# Orihime: readable receipt QR

## Problem and scope

The current QR embeds a complete temporary S3 download URL in its fragment. Production measurements were about 1,980 URL bytes, QR version 37 / 165 modules, displayed at 280px. This is too dense for the exhibition.

Replace the long payload with a cryptographically random, single-PDF receipt token. Preserve the existing Lyra API, authentication, export queue, images, billing and store/download flow. Add only an isolated receipt relay to the Orihime hosting tier; it does not modify the main Lyra backend code or database.

Spec basis: Unified Spec §§2–5 (product, architecture, authentication, bounded private export delivery), §8 (input/output safety), §10 (verification).

The relay's hosting-tier capability contract is specified here. It adds no public route or authorization exception to the existing Lyra API. Deployment-specific account IDs and bucket hostnames are operator-supplied parameters and are not published in fixtures or templates.

## Contract

- An authenticated exhibition client first completes the existing PDF export.
- `POST /orihime-receipts` accepts only an export job UUID. It forwards the caller's token only to the fixed existing Web export-status endpoint. Existing API ownership and Web-client authorization remain authoritative; a client cannot provide a download URL or storage key.
- Store the validated, short-lived signed PDF URL under a new random 128-bit token in a separate encrypted, nonpublic receipt bucket. Bound the record lifetime by the signed URL expiry and five minutes. A one-day storage lifecycle cleans up inactive records.
- `POST /orihime-receipts/resolve` accepts only the receipt token and returns the still-valid signed PDF URL. The token is the capability to that PDF only. Expired/missing records fail closed.
- QR content is the existing public origin plus `?receive=1#r=<token>`. Authentication tokens and PDF URLs are absent. The fragment and resolve body keep the capability out of landing/referrer URLs.
- Serve the relay through a narrowly scoped CloudFront origin and Lambda Function URL with origin access control where supported. The Lambda role accesses only its own receipt bucket/prefix and log group. Do not broaden existing image/worker roles or make any bucket public.
- The receiver retains compatibility with existing five-minute `#url=` links. New receipts resolve asynchronously with cancellation and explicit loading/expired states. Apple/Android buttons retain the existing store-open and PDF-download actions.
- Render a large QR with a standard four-module white quiet zone. Keep the QR payload below 100 ASCII bytes and verify a low QR version using production-length synthetic inputs.

## Security and failure handling

Use bounded validated JSON, fixed HTTPS upstream origin, allowlisted signed-PDF hosts, no redirects while forwarding authorization, bounded timeouts, no credential/signed-URL logging, no-store responses and a server-enforced expiry. Reject unsupported methods, malformed tokens, unfinished exports and unauthorized/foreign export IDs. The relay is independent of the main generation pipeline.

## Work ownership and verification

Delegate the relay implementation and its isolated unit tests; root owns frontend, infrastructure review, integration and deployment. Workers must not perform production operations, change existing checkout edits, or handle secrets.

Write relay tests before implementation. Verify ownership delegation, forged/foreign authorization, malformed inputs, URL host/expiry checks, unavailable storage, missing/expired capabilities, and cancellation/old-link compatibility in the browser. Run offline targeted tests, then GitHub CI for strict type checking, relay bundle and Orihime production build/browser workflow. Verify deployed authorization denial, expiry and signed-PDF receipt; compare public files with the verified artifact and invalidate all frontend paths.

Use the existing isolated Orihime branch/checkout because the original checkout contains unrelated user edits. Do not retry local build/browser operations previously rejected by automatic review; use CI.
