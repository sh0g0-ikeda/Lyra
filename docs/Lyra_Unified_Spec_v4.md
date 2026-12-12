## Orihime story dialogue and image interaction (2026-12-11)

Orihime consultation choices are one set per stored assistant message. New Mobile
requests choice_details=1 for message identity, answered state and the selected
option; omission preserves released strict response shapes. Only the latest
unanswered clarification is eligible for button or free-text submission. Stable
request keys are preserved for uncertain retries. Selected options use a light
purple background and black text. Active progress is a separate tail activity.
The Orihime avatar opens the existing image preview on tap.

Before character extraction, require actual names and concrete physical appearance
grounded in the active saved manuscript. The internal story_setup proof is bounded
and validated with the same named-source and appearance-ownership rules as editor
autofill. The verified episode version is passed into provider preparation.
Names or appearance discussed only in chat, unaccepted draft suggestions,
personality alone, forged quotes and other-character evidence do not satisfy it.
Normal editor APIs and already prepared provider replay remain unchanged.

When assembling an episode, obtain names, appearance, scene place/time, visual
action and attributed dialogue through consultation before proposing manuscript
input. The output begins with タイトル： and 登場人物 with physical cast profiles,
then ○場所（時間）, indented staging and 名前「台詞」. Every speaker must belong to
the opening cast. Persist the manuscript only after its proposal is reviewed.
Offer the two-way checkpoint ストーリーをもっと深ぼる / いったん今の設定でストーリーを作る
after sustained direction consultation; do not restart direction questions after
the user chooses drafting. Do not force this flow on factual answers.

For four pages, aim for the reference density: roughly 850–1,000 non-whitespace
Japanese characters, 20–30 dialogue lines and 15–20 staging lines. These are
calibration targets, not rigid quotas or page-count guarantees. Use a requested
page target only when the user explicitly states it. Ignore the editor's default
estimated page setting, even four pages, while writing. Preserve explicit authored
boundaries and a complete, drawable story. After the manuscript proposal is reviewed
and saved, Orihime invokes estimate_episode_pages using the same estimation service
as 話の長さから推定. Only its authoritative result can update estimated_pages;
the planner cannot assign a count. Applying the prepared estimate is revision-fenced
and atomic with the action receipt. The ordinary editor estimation API stays read-only.
Orihime speaks in a bright, friendly schoolgirl style ending in コト！; manuscript
character dialogue, exact option labels and technical/billing terms retain their
own content and meaning.

Image adoption is enabled only when the candidate is ready/reviewed and its run
is waiting for image adoption or is terminal under the existing server contract.
Refresh state after adoption and conflicts; preserve target revisions, ownership,
terminal adoption compatibility and uncertain-request idempotency.

Adopted agent page images retain their durable artifact identity. Page confirmation,
export and thumbnails accept that namespace only after a schema-attested lookup
matches the current page image, exact adopted/ready artifact, work and current
personal ownership or organization membership. An opaque process-local proof also
guards final-image copying. Chat reset does not invalidate official images; old
artifacts and undo snapshots remain protected by the existing retention policy.
The final layout guide stays last when approved agent references are merged.
Validate frozen official references before applying the sealed agent overlay;
derive the effective reference snapshot and image-role numbering from those
authorized inputs and the actual merged order. Never bypass snapshot validation
or reload mutable settings to repair a mismatch.
Image review uses the accepted generation quote's frozen composition, dialogue,
cast and authorized references (at most 64,000 UTF-8 bytes and 12 reference images).
Missing or mismatched review context fails closed without another generation.
Absent previous-page images are intentional unless explicitly approved as input.
Terminal generation failure is distinguished from review in progress; successful
adoption is reconciled after refresh and page confirmation is labeled separately.

The gear menu offers an explicitly confirmed トークルームをリセット action.
It retires the current episode chat and creates a fresh chat in one transaction;
the old conversation cannot be read by users or any model context/search tool.
Billing and provider audit records remain internal. Work content, manuscript,
official adopted images and wallet balances remain intact. Reset requires scoped
editing permission and an idempotency key. Running/waiting work, unsettled provider
reservations or unfinished jobs block reset until stopped and finalized. Replaying
the same reset key returns the same new chat. All old chat/run/choice/artifact and
notification entry points reject retired rooms; search excludes retired rooms.
Shared organization rooms explicitly warn that reset affects all their editors.
The current agent binary requires the exact 065 retirement schema before agent
enablement or drain access. Runtime attestation proves the new columns, partial
indexes, receipt constraints and migration history; malformed shapes fail closed.
Earlier schemas remain attestable for compatible non-agent features. The release
inventory explicitly includes 065. Retiring the first chat forbids rollback to a
binary that cannot exclude retired conversations.

Long, variable-height conversations remain scrollable through the last row with
the keyboard and composer visible. Loading older history preserves its anchor;
tail updates follow only when already near the bottom. Pending activity remains
at the tail and does not duplicate choice sets.

# Lyra Unified Specification v4

## OrihimeAI production feedback revision (2026-12-10)

The user's post-release feedback supersedes conflicting Orihime UI and funding
rules below. Use `OrihimeAI` consistently in user-visible agent names and the tab.
Render user messages on the right and assistant messages on the left with the
supplied portrait clipped to a circular avatar. User bubbles use the Lyra gold
surface with dark text; OrihimeAI uses a purple surface with light text. Use plain conversational text,
without visible Markdown markers. Story brainstorming should offer meaningful
four distinct direction choices as buttons by default, after the assistant's
explanation, while preserving free-text alternatives and combinations. Use animated
typing dots, a composer immediately above the bottom tab bar, and no permanent
usage disclaimer or introductory prompt. Keep balance and charging inside the
settings sheet only, with device safe-area padding on every charging action.
The send arrow becomes a ChatGPT-style stop control during an active request:
a dark square inside a light circular button at the same composer position.
Remove stop buttons from conversation bubbles. While awaiting a story choice,
an empty composer permits stopping; entered free text changes the control to send.
Disable repeat cancellation and restore send when the request finishes.

One Lyra credit now buys one percentage point; a full balance is 100 credits.
The 15 percent margin applies to the conversion from the gauge's credit unit
price to actual API token cost: API budget is 85 percent of that unit price.
The user's clarification explicitly does not require protecting a margin for
every historical sale or promotional grant. All available Lyra credits can fund
OrihimeAI; missing purchase provenance must not block charging. Preserve recorded
funding origins without inventing sales evidence, and retain existing funded
value, incurred usage and idempotency. No account-specific 872-credit exception
is needed under this clarified rule.

Adopting a newly regenerated character image replaces its active character
reference with that single image. Keep historical chat artifacts and reversible
history; do not delete shared storage objects merely to deselect an old reference.
Agent tools for editor buttons must invoke the same supported service/job operation
as the actual editor action, especially story-to-autofill, with authorization,
approval, cancellation, job linking, and metering preserved.
The planner can retrieve each editor action's current validator-derived input
schema and target kind on demand. Model mistakes in read arguments and proposed
payloads are repaired within bounded attempts, without bypassing authorization or
silently changing the user's target. Retryable structured provider failures use
the existing worker retry budget; refusal does not retry automatically.

Implementation design: branch from the deployed source 71ac7606 in an isolated
checkout because the primary workspace has unrelated changes and an older base.
Parent owns integration, production-log analysis, creative execution and updated
specification. Sol owns bounded funding review/implementation; Terra owns Mobile
chat presentation and corresponding tests. Both review and integration retain the
existing Route/Service/Repository/Worker boundaries and strict legacy API schemas.
Write failing behavioral regressions before changes, then verify funding/replay,
autofill dispatch/results, image adoption and chat controls. Run backend/Mobile/Web
gates and two fresh released-client compatibility audits before any further
production rollout. No store or OTA publication is authorized by this revision.

## Work chat agent implementation contract (2026-12-09)

### Orihime target specification (2026-12-10; implementation authorized)

This section records the user's December 10 decisions and supersedes the older
product behavior below where they conflict. It is a target specification, not a
claim that the deployed December 9 implementation already provides this behavior.
The user approved the interactive HTML mockup on December 10 and authorized
implementation, with colors/type/spacing matching the existing Lyra screens.
Production deployment is authorized only after two separately recorded strict
compatibility audits both pass against the currently released Mobile binaries and
the final candidate server/database. A material change after either audit requires
renewed verification of the final candidate. After an authorized deployment, produce
and deliver a production-connected APK; store submission/OTA remain out of scope.

Implementation design: preserve the dirty feature worktree at 9aba60f5 rather than
switching/resetting it. Parent owns integration, provider metering, additive public
contracts/routes and release evidence; Sol owns the bounded tool-result execution
loop and existing creative-service adapters; Terra owns the approved Mobile layout;
the billing Sol owns additive budget domain/persistence and migration 062. Existing
image charges/refunds and non-agent APIs retain their contracts. Each provider call
inside a trusted agent execution context reserves and settles budget exactly once;
ordinary OpenAI callers have no agent billing side effects. Unknown outcomes retain
reservations until reconciled. Mutations, billing, jobs and cancellation keep durable
idempotency, authorization and revision fencing. Additive responses need explicit
new-client opt-in or new endpoints because released clients parse strict schemas.

Write meaningful failing tests before behavior changes. Validate the three creative
acceptance flows, all existing-operation coverage, per-operation decisions, image
display/adoption, busy-chat rejection, billing/replay/concurrency/cancellation, and
unchanged ordinary editor/generation/export/billing flows. Release gates include
unit and PostgreSQL integration tests, migration/invariants, backend/Web/Mobile
build/type/lint checks, browser/mobile smoke, the two independent compatibility
receipts, and actual deployed runtime health. Report device/provider test limitations
explicitly; do not present mock success as a completed creative workflow.

The conversation is bound to the episode currently selected in the editor. Lazily
create that episode's chat and reuse it on later visits. Do not provide work-level
or chapter-level agent chat screens, or a hierarchy picker inside chat. An explicit
instruction such as propagating a character change across the work may expand the
run's target scope to the containing chapter/work after an impact explanation and
the appropriate approval; it does not move the conversation to another chat.
Snapshot the episode identity when a request is sent so switching editor episodes
cannot retarget an in-flight operation. Preserve historical chats and old clients'
contracts; removing selection UI does not authorize destructive data migration.

The persistent surface is a conversation and a keyboard-safe composer. Put a small
photo-attachment control to the left of the message field and an arrow send control
to the right. No separate character/page/panel, image-purpose or retry forms are
required. Infer targets from the request, images and authorized current saved data;
ask only about ambiguity that materially changes the action. Every alternative,
approval and adoption decision is an actual button/card, with free-text replies
still possible after active execution stops. Keep settings, including auto-charge,
in agent settings rather than permanent composer controls.

While executing, show an ellipsis and a stop action. Do not stream internal
reasoning, tool calls, progress narration, raw JSON or internal identifiers. Still
show necessary decisions, errors and the final outcome. New instructions cannot be
sent or queued during active execution; the user must stop first. The server must
enforce this across clients, not just disable the send button. Approval/adoption
buttons and cancellation are control actions, not queued new instructions. Retain
internal durable receipts and operation states for recovery and truthful outcomes.

All existing production, work-management and export operations after initial work
creation must be reachable from this episode conversation, including chapter and
episode creation/management, characters/states/references, story, pages/panels,
layout/dialogue, autofill, generation, cancellation, adoption, undo and exports.
Account, subscription and organization administration remain outside the creative
agent scope. Orihime charge/settings are explicitly included. Authorization and
billing ownership still apply when an instruction reaches a parent or sibling.
When Orihime new-request admission is enabled, reference-import analysis and entity
state-reference generation must also be enabled and configured at process startup;
fail startup before presenting or approving a paid operation if either capability is
unavailable. This fail-fast requirement does not apply to the legacy agent when
Orihime is disabled, or to drain-only operation that accepts no new Orihime requests.

Major story replacement or foundational restructuring must use Lyra's existing
autofill pipeline to derive settings and page/panel content. Do not replace that
pipeline with the agent manually reconstructing all structured fields. Local
changes to already-autofilled settings may use targeted edits. Keep the existing
autofill models/quality gates and saved-input generation rules; the Orihime model
selection below does not replace those underlying services' models.

Every generated image, including a regeneration, is posted in the conversation and
awaits the user's button decision before adoption. Images open in an enlarged,
zoomable view. Existing authorized saved images can also be retrieved and displayed
on request, for example "show page 7"; displaying one does not require regeneration.
Never hide an attempt behind automatic regeneration. Preserve the maximum of two
self-regenerations per image, with separate paid-operation approval each time.

Normal edits within the requested scope run autonomously. Settings changes, scope
expansion, destructive actions and paid image-generation operations each require
an understandable impact/cost confirmation with buttons. Approval is specific to
that operation and its inputs/revisions, not a blanket approval for future actions.
The enabled auto-charge setting is standing authorization for Orihime refills only;
it does not approve image-generation charges or purchase more Lyra credits for cash.
Submitting a request with the balance/auto-charge policy disclosed authorizes its
bounded metered reasoning and ordinary in-scope edits; individual provider calls
do not each need a button. An important operation or separately charged image job
does need its own approval. Auto-charge cannot expand that operation's approved
scope or authorize a new user request.

Design basis: OpenAI Agents SDK running-agents and tools guides
(`https://openai.github.io/openai-agents-js/guides/running-agents/`,
`https://openai.github.io/openai-agents-js/guides/tools/`). Execution must feed tool
results back into bounded model decisions until the requested outcome is reached
or a specific user decision is needed. Reuse Lyra's existing autofill and generation
services as tools; do not ask users to operate editor buttons to continue a chat
request. Preserve durable leases/receipts, scoped authorization, cancellation,
revision checks and credit accounting. Settings, scope expansion and separately
charged operations retain explicit, understandable approval in the conversation;
automatic Orihime refills follow the standing auto-charge setting above.

Affected future layers: Mobile/Web conversation and editor-context integration;
agent tools/planner/durable execution; existing service adapters; additive credit,
usage and settings persistence. Existing API and ordinary Mobile flows remain
compatible. Parent owns this specification and integration; an independent Sol
review checks credit assumptions against the existing billing contract. This
implementation uses the failing-test, integration and release gates above.

### Orihime balance and AI cost contract (2026-12-10 target)

- Stripe funding must have an immutable one-to-one association between its verified
  webhook event, payment record and credit grant. Additive migration 063 validates
  the original scope, external payment ID, credit count, bucket and price snapshot.
  Never match payments by amount, credit count, time proximity or recovery records.
  Record evidence in the same transaction as a newly applied grant. On pre-063
  schemas, ordinary billing remains available without recording this optional
  evidence; Orihime admission/draining requires an exactly attested 062+063 schema.
  Existing balances and historical ledger rows remain unchanged. Historical grants
  without exact evidence are unknown-paid, including manual grants the user could
  not confirm as free. They cannot fund Orihime until independently reconciled;
  signup bonuses and other explicitly verified free grants remain promotional.
  Refund/dispute recovery stays separate. Retain immutable financial evidence on
  account anonymization, just as the existing payment and credit ledger records.
  Migration 063 also admits the existing organization writer's positive
  `purchased_grant` ledger kind, which earlier database constraints incorrectly
  rejected. Keep its API kind; allow it only in an organization scope. Existing
  personal grant, consumption, refund and reversal constraints remain enforced.

- Give an initial 50% balance; free Lyra credits may also fund Orihime.
- 10 Lyra credits buy 100 percentage points; 1 credit buys 10 percentage points.
  Manual partial refills are supported. Auto-charge defaults to on, can be disabled
  in agent settings, and refills to 100% when the next operation lacks budget.
- Auto-charge spends existing Lyra credits only. With auto-charge off or insufficient
  authorized credits, pause before further AI expense and preserve completed work.
- Never discard paid residual value when integer-credit refills exceed 100%. Keep
  that excess as an auditable carry balance for subsequent use; display/refill
  arithmetic must reconcile to the complete credit and usage ledger.
- Paid-credit-funded AI usage must retain at least 30% gross margin against AI-token
  cost. Initial/free-credit usage is separately accounted promotional expense, as
  explicitly accepted by the user, not fictitious paid revenue.
- Manga/reference image generation retains the existing separate Lyra credit price
  and approval flow. Orihime image understanding/decision tokens use its balance.
  This policy does not change existing image-job debit/refund semantics.
- Failure or cancellation does not refund already-incurred Orihime AI-token cost.
  Unspent reservations are released; do not invent a charge for tokens never used.
  Unknown provider outcomes must be reconciled without duplicate charges or treating
  an uncertain call as free. Successful content undo does not reverse incurred cost.
  Unknown costs remain held/unsettled and unavailable for further spending until
  usage evidence or audited reconciliation determines consume/release. A timeout
  escalates reconciliation; it does not silently refund or double-charge. Keep this
  meter outside ordinary generation-job automatic failure/cancellation refunds.

Accounting must be server-authoritative, scoped to the correct personal/organization
billing owner, atomic and idempotent. Initial grants must not repeat when creating
another episode chat. Paid and promotional funding require distinguishable ledger
provenance. Unpriced existing balances cannot silently be assumed fully paid.
Approval to edit an organization work is not permission to debit its shared credits.
Organization auto-charge settings require `manage_billing`; shared-credit refill,
reservation and execution require the existing `generate` authority and enabled
billing policy, revalidated server-side. Personal and organization balances/settings
cannot substitute for one another. Store each funding lot's source ledger event,
paid/promo status, verified revenue basis and minted AI-cost cap, including carry.
Allocation follows existing monthly-before-purchased credit consumption and a
documented deterministic lot order. Reconcile legacy history where possible;
only known free grants are promotional expense. Unknown grants or unproven paid
revenue cannot mint a cost cap. Initial 50% is a promotional spending cap,
not credit revenue; it is granted once per eligible identity, not per chat.

The user's GPT6 Terra choice maps to the currently documented `gpt-6.1-terra` API
model. Use Responses tool calling; do not silently replace the model or its pricing
tier. Official Standard pricing checked on 2026-12-10, USD per 1 million tokens:

| Input context | Uncached input | Cached read | 30-minute cache write | 12-hour cache write | Output |
| --- | ---: | ---: | ---: | ---: | ---: |
| Up to 272K input tokens | 1.00 | 0.05 | 1.25 | 2.50 | 5.00 |
| Above 272K input tokens | 2.00 | 0.10 | 2.50 | 5.00 | 7.50 |

Apply actual eligible rate categories without double counting. Pricing tier,
regional surcharges, cache policy, foreign exchange and provider price revisions
must be represented in cost records; the table alone is not a perpetual quote.
Reported output includes non-visible reasoning/formatting/tool-call tokens. Count
all agent calls, history, tool schemas/results, compaction and charged retries, not
just user-visible messages. Include text/vision provider usage of existing autofill
tools invoked by Orihime, at each underlying model's actual rates. Keep standalone
editor autofill's existing pricing unchanged. Image-generation provider cost belongs
to the separate image-credit charge, not a second Orihime debit. Allocate each
provider call's cost once; do not quote every underlying model at Terra rates.
Autofill receives a trusted server-issued agent execution context/receipt, not a
client-supplied billing-origin flag. Every internal provider call and retry reserves
budget before dispatch; exactly one meter settles its actual model/tier/usage.
Asynchronous completion or failed persistence cannot lose the incurred-cost receipt.

Image count and text length are workload metrics and useful forecast inputs, not
safe billing units. Image input cost depends on actual tokenization and detail.
Count the full request through the provider input-token-count endpoint, including
images/tools/history, then reserve bounded output cost before dispatch. Settle
against provider usage. The inspected image-sizing guide does not list a Terra 6.1
multiplier; do not borrow a different model's multiplier or invent a fixed per-image
price. A Standard short-context image measured at T uncached input tokens costs
T / 1,000,000 USD for its input, excluding text, cache differences and output.

Let P be the verified minimum revenue value in JPY of one eligible paid credit on
the chosen consistent revenue basis. Full paid balance authorizes at most 7 * P JPY
of AI-token cost; 10% authorizes 0.7 * P JPY. Usage percentage is 100 * actual JPY
cost / (7 * P). Reserve a conservative cost upper bound before each provider call,
refill or pause when it does not fit, and reconcile actual usage afterward. Bound
output, retries and concurrent reservations so overspending cannot be noticed only
after it has occurred. Currency/pricing changes require updated admission budgets;
do not silently erase already purchased value. Unsupported/unverified pricing must
block new paid budget admission until it can meet the margin contract.

Repository pricing evidence (`src/domain/constants/billing.ts`): personal plans
are JPY 1,000/100 credits and JPY 3,500/350 credits, both JPY 10/credit; one-time
packs are JPY 22/credit; enterprise monthly grants exceed JPY 10/credit. Thus P=10
gives an illustrative 70 JPY full budget, 7 JPY per 10%, and 35 JPY for the initial
promotional 50%. These are repository-based calculations, not a verified live
revenue floor: store-local prices, discounts, tax basis and existing credit funding
provenance still need verification before a production monetary constant is set.
Payment/platform/hosting costs are outside the user's AI-token-only margin measure.

Sources checked: [Terra model](https://developers.openai.com/api/docs/models/gpt-6.1-terra),
[API pricing](https://developers.openai.com/api/docs/pricing),
[token counting](https://developers.openai.com/api/docs/guides/token-counting),
[image input accounting](https://developers.openai.com/api/docs/guides/images-vision).

Completion requires the coding-agent-like editing experience requested by the
user: a natural-language request must drive authorized context discovery, tool
selection, actual saved edits/autofill/generation, observation of those results,
and the next decision or a verifiable final result. A successful API call or a
clean screen alone is insufficient. Required end-to-end scenarios use no manual
character/page/panel selection forms: (1) derive characters and page content from
an episode story and generate manga; (2) change a named character and propagate
the requested changes to relevant pages; (3) inspect a specified panel, explain
the issue, and improve its content/layout. Consultation must remain available
without writes. Required decisions appear in the conversation; ordinary editor
screens must display the saved results produced by the agent.

Additional acceptance checks: editor episode identity is retained without a chat
hierarchy picker; large story changes actually invoke existing autofill; every
generated image and requested saved page image appears and can be enlarged; each
important action has buttons; only ellipsis/stop appears during execution; new
instructions are rejected until stop settles; auto-charge on/off, refill-to-full,
carry, initial-grant replay, paid/promo separation, exact usage/cancellation and
parallel balance reservations respect the cost cap. Re-run released-client and
ordinary image-credit/refund regression checks when implementation resumes.

### December 10 execution and compatibility details

Orihime v2 proposes exactly one operation at a time and observes its durable
result before choosing the next operation. The legacy agent proposal contract
remains unchanged. Bulk image requests use individual image approvals and image
adoption; the editor's existing auto-confirm batch APIs are not agent tools.
State-reference and uploaded-reference results persist a server-authored required
confirmation. Reclaim must create that pending confirmation before calling the
planner again. Image replacement approval names any reference it will remove.

The ordinary editor's CRUD, saved-image retrieval, readiness diagnosis, story
consultation, existing autofill, reference import/adoption, page confirmation,
job history/cancellation and PDF/ZIP exports are composed as scoped typed tools.
Read-only quote/read/export operations do not require mutation approval. Job IDs
are revalidated against the selected work, even for another work owned by the
same user. Hiding a job only hides its history. Export job/outbox/agent wait are
created in one transaction under the run lock; cancellation invalidates the
worker lease for that step's export without canceling unrelated editor exports.

User image uploads remain limited to 5 MiB. Server-verified saved/generated images
can retain their original bytes up to the existing 20 MiB stored-image limit.
The new 062 constraint distinguishes trusted ingestion; applied migration 060
is immutable. Provider reference input is separately bounded to 5 MiB without
replacing the stored/downloadable original. Old artifact response schemas and
ordinary Mobile image access restrictions remain unchanged.

Paid capacity uses each remaining credit lot's actual revenue evidence, including
proration, rather than assuming every credit earned JPY 10. Known free funding is
separate. Refund/dispute/revocation quarantines unspent paid capacity. Historical
store receipts without reliable price evidence cannot fund new paid capacity;
future store price evidence is saved as optional versioned metadata, and failure
to obtain it must not break existing store purchase/credit grants.

Reservation includes the actual input count and bounded output. Orihime planning
may reduce its requested output limit within a verified minimum of 4,096 tokens
when budget is limited. Existing nested autofill output limits are preserved.
Explicit manual carry can fund calls requiring more than nominal 100%; automatic
refill still stops at 100%. A minimum request that cannot fit pauses with a clear
message rather than repeatedly charging or retrying. Manual funding can resume
that pause; merely enabling auto-charge does not repeatedly resume it. Replay
retains the original request identity and charged results across output-limit
selection. A provider response that actually hits the reduced output limit remains
settled and enters a separate clarification wait. Charging cannot replay that
incomplete response or dispatch another paid attempt; the user must stop and send
a smaller new request. Provider-pricing expiry blocks new calls but preserves settlement of
already-incurred usage; production needs an operated pricing refresh procedure.

Pricing refresh deployment requires an immutable evidence manifest: source build,
exact model/band/cache catalog hash, verified FX and surcharge, revenue-floor
evidence, margin basis points, verification time and expiry. Updating the version
label alone is not price verification. Provider USD-rate changes require a new
catalog build; verified FX/floor/window changes can use the same build. Preserve
minted lots and the pricing snapshots of already reserved calls. Before expiry,
stop new admission, allow incurred calls to settle or enter reconciliation, update
API and generation workers to the same manifest first, retire old tasks, and
update the recovery-owning agent worker last (or keep it stopped during the roll).
Attest every role before resuming admission. Only pricing-wait runs may
recover after a fresh snapshot; held outcomes require reconciliation, insufficient
balance requires funding, and incomplete output requires a new request. Expiry
monitoring and a responsible update procedure must exist before production enable.

Before release, freeze one candidate and record two distinct released-Mobile
compatibility audits against it. Tests with mocked providers are contract evidence,
not real-device or live-model evidence. Preserve any unverified conditions and
existing release-checker violations in the release decision; never silently
reuse a release-specific exception or describe a red gate as passing.

### December 9 deployed baseline and compatibility record

The following describes the historical implementation and release evidence. Where
product behavior differs (hierarchy chat screens, blanket proposals, FIFO new
instructions or creation exclusions), the December 10 target above governs future
work. Historical database/API compatibility requirements still apply.

This additive feature implements the authorized mobile-first work/chapter/episode
chat editor. Design basis: sections 3–8, 10 and 11 below. The implementation base
is `0e390db9` (PR 284), not the older root checkout or main; the root checkout has
unrelated dirty files and remains untouched. The December 9 follow-up authorizes
production deployment and a production-connected internal APK only after renewed
functional and released-Mobile compatibility audits pass. Production deployment
follows the staged activation contract below. Store submission and OTA publication
are not part of this change.
PR review targets `codex/restore-panel-situation-20261208` (PR 284 head),
so this feature's diff does not include the unrelated release stack above main.

Routes, services, repositories, provider adapters, a durable worker and Mobile
participate. All public endpoints are additive under `/api/agent`. No existing
request field becomes required, no published response/job enum changes, and no
existing migration is edited. A default-off feature flag and authenticated
capabilities endpoint gate new admission. New Mobile handles an old backend's
missing capability without disabling any existing editor or generation flow.
Existing binaries' contracts must be exercised against the expanded database.

Released-client isolation also applies to candidate generation jobs. A persisted
`agent_candidate` or `agent_generation_input` key identifies a private agent lane,
including malformed or null marker values. The ordinary jobs API must exclude
these jobs before pagination and deny detail, cancellation, hiding and incidental
recovery without changing job or credit state. Agent execution and its privileged
cancellation path retain access. This boundary does not depend on admission being
enabled and must work before the additive agent schema is installed.
Ordinary generation notifications must exclude this lane both when creating the
outbox and when claiming or revalidating an already queued delivery. Agent run
notifications continue exclusively through the capability-gated agent channel.
Validation uses the unmodified 1.0.14 and 1.0.15 mobile clients against the new API
and PostgreSQL, plus ordinary/agent job and notification regression tests.

### Audit repair contract (2026-12-09)

The nine audit regressions are fixed without changing released Mobile request,
response or job enums. Parent ownership covers admission/drain configuration,
public contracts, maintenance pruning, bounded history and integration; Sol owns
candidate adoption, expired quote recovery and terminal step settlement; Terra
owns Mobile selection, saved retry policy and push-capability synchronization.
Tests reproduce each failure before implementation and preserve existing schema
and data. Authorization, approval/revision/price binding and idempotent debit,
cancellation and refunds remain mandatory; migrations 059–061 are not rewritten.

`WORK_CHAT_AGENT_ENABLED` admits new work. Independently setting
`WORK_CHAT_AGENT_DRAIN_ENABLED=true` keeps the installed runtime and dedicated
workers available. The capabilities response retains `enabled` for admission
and adds optional `drain_enabled`; old clients without chat are unaffected.
Drain mode allows only existing chat resolution and existing request reads,
decisions, cancellation, adoption and undo. New chats, messages, uploads and
settings requests are rejected. With both flags false, no agent dependencies or
schema access are introduced into the historical runtime. Enable drain before
admission, and disable admission before draining; turn drain off only after
accepted work is settled.

Page-image adoption rechecks the shared character/reference inputs under locks.
Unaccepted expired generation quotes recover only within the approved input,
model and price; changed conditions require renewed review. The approved model
is persisted in the proposal command envelope and included in its human-approved
digest, independently of short-lived quote receipts. Receipt pruning or a crash
before receipt persistence cannot silently select a different model. Legacy
generation proposals without that binding require fresh review before admission;
already accepted jobs still replay without a second charge. Terminal failures
distinguish completed, failed and unexecuted operations. Maintenance excludes
agent markers and, when its schema is attested, durable agent job references
before pagination and deletion, preserving ordinary expired-job pruning.
History supplied to the planner fits a character budget while preserving the
current request and explicitly identifying omitted history. Push deep links
cannot override a subsequent explicit workspace selection; saved retry settings
and push capabilities are refreshed from the server.

Validation covers these regression tests, authenticated unmodified released
clients on old/expanded persistence paths, full CI, and independent integrated
review. Release validation additionally exercises the actual provider with
synthetic inputs and checks production configuration and database invariants.
Real-device validation is reported separately from automated compatibility checks.

Agent orchestration and candidate generation have separate worker entrypoints.
The candidate consumer uses a dedicated SQS queue and private artifact storage;
both consumers check the persisted job lane before calling a generation service.
The orchestration worker runs bounded parallel chat claims, dispatch recovery and
notifications, and drains claimed work on shutdown. Queue isolation, candidate
storage injection, restart recovery and shutdown are verified before deployment.
Image retention and erasure depend on attested schema availability, independently
of the admission feature flag. Turning chat off must not lose artifact/undo images.
Before enabling this feature, upgrade all saved-image pruning and deletion workers;
old binaries do not understand these references. Keep saved-unreferenced pruning
disabled during mixed-version rollout. The new pruning command attests the schema
before deleting anything and refuses incomplete or unsupported migration states.

There is one lazily resolved chat for each authorized work, chapter or episode.
The server derives and validates the hierarchy and organization. Messages are
idempotently enqueued with a client request ID. One chat processes requests FIFO;
different chats may progress concurrently, including in the same work. Server
leases and step receipts survive restarts. Waiting for approval, jobs or adoption
does not repeatedly invoke the language model. A separate cancel action stops
future steps and cooperates with the existing generation cancellation contract.

The agent retrieves bounded relevant official data and related chats within the
authorized work. Official facts, adopted direction and unapproved conversation
are distinguished. Retrieved text/images are data, never authority for tool
permissions or approval. A single agent run uses bounded, typed read/edit tools;
there is no arbitrary SQL, code execution or model-accessible approval tool.

Before mutations, a proposal names changes, affected resources, scope expansion,
base revisions and image charges. Approval binds its version and digest. Changed
inputs/permissions/prices require a new review rather than stale writes. Settings
changes, including character defaults, style and retry policy, are included.
Approved text/structured edits persist directly; images remain distinct candidates
until explicit adoption. Existing official images remain available throughout.
Reference candidates and dependent page candidates carry explicit lineage.

Supported actions include character create/update/reference generation; episode
story consultation/update; panel text/composition/background/layout editing;
page/panel insertion, deletion and ordering; and page generation. Work creation
and chapter/episode creation/restructuring are excluded. Consultation never writes
official content, and ambiguous requests receive concrete alternatives. Both
parties can attach images for character, appearance, pose/composition or visual
style reference; annotation and pixel editing are not required.

Images have stable authorized artifact IDs, validated MIME/bytes, thumbnails and
retention metadata; expiring delivery URLs are not their identity. The agent
visually inspects actual generated output against the approved instruction.
Self-regeneration defaults to two attempts per image (three including the first),
is user-configurable within a server bound, and always requires additional-credit
approval before a new paid attempt. Technical retries retain the original receipt.
Existing quote, debit, dispatch, refund and provider provenance rules apply.

Runs continue server-side when Mobile closes, and completion notifications reuse
compatible native delivery infrastructure. New requests in a busy chat queue
rather than interrupt. Concurrent writes use authoritative row/revision checks,
including shared-character dependencies; a work-wide execution mutex is forbidden.
Progress distinguishes completed, failed and unexecuted operations.

Request-level undo uses operation before/after records and version checks. It
never restores an entire old work snapshot over unrelated edits. A reviewed undo
preview identifies safe and conflicting changes; confirmation revalidates them.
Image adoption and structural edits participate; successful image charges are
not refunded merely because a content change is undone.
Available changes to the same resource within a request form one undo group,
including character settings and reference-image adoption for the same entity.
The group must be selected together, with an explicit explanation when selection
is incomplete. Changes to independent resources remain independently selectable.

The release audit hardens the proposal boundary: existing content edits require
complete official target reads, including contiguous paginated chunks. A blind
proposal is read and replanned within a fixed repair budget before it can reach
human approval. Direct editing requests should proceed to a proposal rather than
merely offer to prepare one later. Mobile displays the server-computed scope
expansion warning before approval and validates/converts attachment bytes before
upload; leaving the selected chat cancels an attachment still being prepared.

Validation starts with failing domain/contract tests and isolated PostgreSQL
integration tests, then route/worker/mobile tests. Required regressions include
authorization and chat uniqueness, approval/CAS/quote binding, candidate isolation,
retry charging, restart/replay, parallel chats, FIFO/cancel, conflicting undo,
legacy mobile responses and old/new persistence paths. Backend, migration/
invariants, mobile contracts/typecheck/lint/tests/exports and Web regression gates
must pass. The three acceptance scenarios are whole-work red-hair changes with
generation, story consultation without writes, and visual panel critique followed
by approved layout improvement. No production accounts or credits are test data.

Delegation: the parent owns public contracts, orchestration, integration and this
spec; Sol reviews the design and owns the durable repository slice; bounded Terra
work owns image-candidate integration and Mobile in disjoint files. Integrated
authorization, billing and backwards compatibility receive independent review.

### Work chat agent activation and rollback

The December 9 audit follow-up authorizes production deployment and the internal
APK with native completion notifications deferred. Keep
`PUSH_NOTIFICATIONS_ENABLED=false`; opening the chat shows its persisted progress
and results. Store submission and OTA publication remain outside this rollout.
For the authorized rollout, first replace API and existing worker binaries
with this compatible build while both `WORK_CHAT_AGENT_ENABLED=false` and
`WORK_CHAT_AGENT_DRAIN_ENABLED=false` and the old
schema remains in place. Retire pre-agent binaries before applying migrations:
their strict startup attestation does not recognize the expanded catalog.
Keep the feature disabled while applying additive migrations 059, 060 and 061.
For the existing `production44_expanded_pg18_v1` database through migration 058,
the general lineage-bridge command is not the release entrypoint: its bridge
precondition rejects this already expanded lineage. Likewise, the historical
production44 expansion command ends at migration 050. Use an audited one-off
runner with exact pre/post schema attestation, pinned hashes for only 059–061,
the existing migration lock and journal primitives, and a rehearsal on the same
expanded PostgreSQL 18 schema. Never rewrite prior receipts or relax attestation
to make either historical command proceed.
Runtime catalog attestation must
recognize the complete set. Existing Mobile APIs and generation consumers remain
available. Update image retention/deletion consumers before admitting artifacts;
keep saved-unreferenced pruning stopped until no old pruning binary remains.

For Orihime v2, show a reviewed image before its review and any linked
regeneration approval. Adopting the reviewed image supersedes only that
pending regeneration. A new instruction may defer the decision under the chat
lock and keep the candidate available. Neither path approves a new charge.
Initial approvals, running jobs and unrelated waits retain their busy guards.
Legacy clients keep their existing request, response and approval contracts.

The v2 planner orders identical conversation history ahead of mutable turn
state for prompt caching. Every request still carries its current instructions,
authorizations, observations and nonempty attachments. No answers or approval
decisions are reused.

The production agent image service may scale from zero to eight protected
tasks on its dedicated queue. Each worker receives one message per poll.
The 10-second preview/dispatch hint requests one additional task with a
60-second cooldown. It never resets a busy service to one. The independent
minute alarm requests one task per visible plus in-flight message, capped at
eight, with a warm hint as a floor of one instead of another counted job.
This is an approximate desired count. ECS task protection covers receipt
and processing when surplus tasks retire. Delayed jobs block complete
shutdown. Only 20 idle minutes with visible, in-flight and delayed metrics
available and no warm hints may set desired count to zero.

Keep orchestration, shared generation, admission limits and mobile contracts
unchanged. Before enabling eight, verify regional Fargate headroom for both
services and the always-on tasks, protection and per-poll limits. To revert,
wait for protected work to finish and restore the previous 0–1 stack. Restore
minimum one before removing the scaling policies altogether.

Provision `WORK_CHAT_AGENT_QUEUE_URL` separately from `SQS_QUEUE_URL_GENERATION`,
with scoped producer/consumer IAM and the existing generation visibility/timeout
contract. Start orchestration with `worker:agent` and candidate generation with
`worker:agent-generation` (compiled production wrappers have the `:prod` suffix).
These are separate long-running services, not HTTP request handlers. Set
`WORK_CHAT_AGENT_DRAIN_ENABLED=true` on API and both workers to start the existing
work control plane before opening admission. Enable them
only with quoted page/entity generation, job cancellation, supported image-model
configuration and private image storage/delivery available. Native completion
delivery additionally requires the existing push-provider configuration. Existing
push tokens without the agent capability must never receive agent events.

After worker readiness and non-production acceptance, set `WORK_CHAT_AGENT_ENABLED=true`.
New Mobile discovers availability through authenticated `/api/agent/capabilities`;
an old server or disabled feature keeps the existing editing tabs usable. A Mobile
release is a separate action. Set `WORK_CHAT_AGENT_ENABLED=false` to stop new work,
keeping `WORK_CHAT_AGENT_DRAIN_ENABLED=true` on API and workers. This retains reads,
approval, cancellation, adoption and undo as well as all persisted records.
Drain accepted runs and generation jobs before turning the drain flag off and
stopping workers; a flag change is not cancellation or a schema
rollback. Do not roll pruning/deletion consumers back to versions that cannot see
agent image references. Keep migrations in place when rolling API admission back,
and retain a backend build that recognizes both the old and expanded schemas.

## 1. Status and authority

This document is the maintained index of Lyra's current implementation contract.
The historical v4 file was not present in the repository or its Git history when
this index was reconstructed on 2026-07-13. Where this document and executable
behavior differ, the following sources are authoritative until the discrepancy is
reviewed and this document is updated:

1. SQL migrations in `migrations/`
2. Route validation schemas and service interfaces in `src/`
3. Unit and integration tests in `tests/`
4. Browser contract tests in `apps/web/e2e/`

Applied migrations must never be edited. Contract changes require a new migration,
tests, and an update to this document.

## 2. Product boundary

Lyra is an authenticated manga-production application. A user can create works,
chapters, episodes, optional scenes, entities, page plans, panels, frames, dialogue,
and generated images. Personal work and organization work share the same production
pipeline but use separate ownership and credit scopes.

The primary user flows are:

1. Create a work, chapter, and episode.
2. Write the episode story and optionally add scene context.
3. Create and confirm character reference images.
4. Generate a page skeleton, then apply the story to editable panel fields.
5. Review entities, situation, composition, camera, background, and dialogue.
6. Generate a page image from the current saved inputs.
7. Export selected pages as images, PDF, or ZIP.

### Web and Mobile work creation and legacy compatibility

Web and updated Mobile offer separate series and one-shot creation actions. Both
create a work and its first chapter and episode atomically, then open the story
editor. Web replaces its former library selection screen with the editor and
existing sidebar. Mobile retains its library for choosing works, while successful
creation selects the complete entry graph and opens the story step directly.
One-shot chapters and episodes are hidden only while the saved entry IDs still
identify the work's sole chapter and sole episode. Changes made by older clients
that break this condition restore the ordinary hierarchy without blocking them.

Creation uses additive, authenticated bootstrap and metadata endpoints and a
separate metadata table. Existing Work/Chapter/Episode APIs, response contracts,
released Mobile behavior, ownership, credits and generation jobs remain unchanged. A
scoped request ID makes retries idempotent; different inputs with the same ID
conflict. Partial creation must roll back. Verify legacy response contracts,
authorization, concurrent retries, rollback and legacy child deletion against
PostgreSQL, plus Web creation/navigation and unsaved-draft browser regressions.
Mobile checks unsaved drafts before creating, reuses a scoped request ID after
network failures, and ignores late completions after session, organization,
permission or visibility changes. Do not seed a v2 episode editor query from the
partial bootstrap response; hydrate it through the ordinary episode API so saved
production notes remain intact. Flatten a Mobile one-shot only after its sole
chapter and episode match the saved entry graph; preserve legacy hierarchy
editing as the fallback and retain work-level rename/deletion.

The production-connected internal Android APK profile inherits production
environment settings but uses a separate update channel. It produces an APK with
the existing application identity and remote version-code increment, without
publishing store or production OTA updates. Do not use the suspended staging
environment for this build.

Migrations 056–058 preserve the original request scope even after organization
deletion, and retain a request tombstone after work deletion. Enable the new API
only with the verified `workBootstrap` runtime capability. Release compatible API
and worker code against the old schema first, apply all three additive migrations
through the explicit migration task, then refresh API runtime proofs and release
Web. A partial footprint is unsupported; do not expose Web creation before the
new API is enabled. Existing works are not rewritten.

## 3. Architecture

The December 2026 Orihime visual refresh uses space black `#0B0814`, lavender
`#D9C7FF`, violet `#8F6BFF`, gold `#E6C27C`, and warm white `#FFFDF8`. A static,
input-transparent violet nebula/star layer sits behind readable dark surfaces;
gold primary actions keep dark labels, including selected library entries.
The supplied constellation logo is used by Web, in-app branding and the new APK.
Branding does not alter application IDs, authentication, endpoints or persistence.

- `src/routes`: HTTP input, authentication middleware, validation, response mapping.
- `src/services`: business workflows and transaction boundaries.
- `src/repositories`: parameterized PostgreSQL access.
- `src/domain`: types, constants, schemas, and domain errors.
- `src/infrastructure`: OpenAI, AWS, Stripe, and local adapters.
- `worker`: asynchronous generation job execution.
- `apps/web`: React browser client.

Routes must not implement provider calls or credit arithmetic directly. Services
depend on ports, and repositories own persistence details.

## 4. Authentication and authorization

Production authentication uses Cognito JWT verification. Protected routes require
authentication and resource authorization. A resource lookup must be scoped through
the requesting user's personal ownership or active organization membership; knowing
an ID is never sufficient authorization.

Account deletion stores a keyed one-way identity tombstone before anonymizing the
Cognito subject. Provisioning must reject a subject whose deletion is processing,
pending recovery, or completed, so an unexpired token cannot recreate the Lyra user.
After deletion starts, database guards reject new personal content roots while the
durable deletion workflow finishes.

Organization roles are `owner`, `admin`, `billing`, `editor`, and `viewer`.
Billing authority is separate from editing authority. Public routes are explicitly
limited to health/readiness, verified provider webhooks, static web assets, the
capability-only authentication endpoint, the fixed single-use Google linking
callback, and the organization-invitation acceptance flow where applicable.
Ordinary login identifies the existing user by the verified stable subject. It
never changes that subject solely because an email matches. New user and signup
credit grant share one transaction. Google linking has a separate, recent native
authentication proof and dedicated Google OAuth challenge; ambiguous provider
results are reconciled by reads, never by blindly repeating the link mutation.
The unversioned authentication capability response retains the older clients'
literal `google_ios:false` contract. An explicit `?version=2` response adds
`version:2` and a boolean iOS capability; unknown or duplicate versions are
rejected. New clients accept only the validated v2 response and hide Google on
unconfirmed configuration. iOS activation requires a reviewed login policy and
a dedicated allowed Cognito app client/provider policy. It defaults to OFF.
Mobile identity-link returns use a fixed environment-specific scheme:
`lyra-mobile://auth/identity-link` for production and
`lyra-mobile-staging://auth/identity-link` for isolated staging. A client
cannot choose the return URL, and a browser return never proves linking success.
Mobile Google-link reauthentication requests the native `COGNITO` provider with
PKCE, `prompt=login` and `max_age=0`; it does not persist or replace the active
session. Staging challenge cleanup follows the explicit schedule-enabled switch,
without a fixed calendar end while enabled; callback expiry rejection remains
independent. Google-aware final cleanup is required before enabling teardown.
This provider restriction belongs only to the Google-link wrapper;
shared account-deletion reauthentication remains provider-neutral so Google-only
accounts can obtain fresh proof. Native account verification failures before the start POST are distinct
from an unknown start result and from a failed status read. Capability read
failure cannot discard a previously attempted start's request key or permit a new
start while that result is unknown. Recovery status failures, including cold
returns, retain the existing challenge and never claim that no request was sent.

Google linking recovery design (2026-10-15): preserve the destination Lyra user,
subject, works and credits. A fresh native proof plus the dedicated verified
Google challenge remain mandatory; email equality alone never authorizes a link.
Normalize the Google provider prefix in the pre-signup collision guard. Recover
only an independently verified, unowned external Google authentication profile;
never delete or merge a source with a Lyra user, deletion tombstone, or another
owner. Persist and serialize recovery intent, reconcile ambiguous provider results
by reads, and let a consumed callback return to its fixed status destination
without replaying OAuth exchange or provider mutations. Keep mobile contracts and
frontend unchanged. Implement service/repository/provider regression tests before
behavior changes, including account preservation, stale reservations, concurrent
callbacks, rejected ownership, provider uncertainty and lowercase Google names.
This work branches from deployed 69785dc instead of main to preserve submitted
release fixes; unrelated changes in the primary checkout remain untouched.

Account-deletion POST additionally requires a signature-verified Cognito identity
for the same authenticated subject with auth_time within 300 seconds (at most
60 seconds of future clock skew). Token refresh is not recent authentication.
Mobile reauthentication checks the server-verified user ID before deletion and
preserves the existing session and drafts on cancellation or account mismatch.
Known personal refund/dispute holds or unrecovered credits block deletion before
claim and before anonymization, and are rechecked before external deletion work.
Adjustment and deletion transactions serialize through the personal user row.
After the recovery hold is resolved, the existing deletion flow may continue.
The route returns a stable error rather than extending older blocker unions.

## 5. Persistence and tenancy

PostgreSQL is the system of record. Works are either personal or associated with an
organization workspace. Organization-scoped API requests carry an organization ID,
which is validated against membership before data access.

Mobile panel append, delete, and reorder use an additive Page-scoped structure
command. The command conditionally compares the client's complete ordered Panel-ID
snapshot, shares the Episode generation-admission lock, and updates Panels, Frames,
Balloon order references, and structural layout metadata in one transaction. A Page
retains 1–8 Panels after deletion, while append may repair an empty draft Page. Count
changes select the deterministic default Frame template; reorder preserves Frame
geometry and style. Existing low-level Panel routes and persisted Panel, Frame,
Balloon, prompt, job, queue, worker, and credit contracts remain unchanged.
Balloon create, update, and automatic replacement share the Page row lock and
recheck the complete ordered Panel-ID snapshot plus order-reference bounds before
writing, so they cannot recreate a stale reference during a structure command.

Mobile Assets is a read-only manga library: works lead to chapter headings and a
flat episode list whose titles are the saved episode titles. Chapter ordinals and
work-wide episode ordinals are derived from the current chapter/episode order,
including insertion and reorder, without changing identifiers or persisted order.
The reader keeps its selection separate from editing, provides horizontal
right-to-left paging and vertical reading with the current page preserved, and
allows adjacent episodes across chapter boundaries. Horizontal page navigation
uses swipes with a localized hint below the page; close has a large gold action
separate from the reading-mode control. Episode labels use simple numbers while
retaining the work-wide dynamic ordering. Incomplete chapter or page
queries are reported rather than silently renumbered or truncated. Images use
view-authorized short-lived HTTPS CDN URLs only; reading never invokes export or
forwards API credentials to the CDN. A failed image can refresh its page URL once
automatically per authenticated scope and image revision, then requires an
explicit read retry. Unavailable or ungenerated pages remain visible placeholders.

Images are stored by opaque S3 keys. User input is not interpolated into storage
paths. Database responses may contain stable image metadata, while production image
delivery uses authenticated export or short-lived CloudFront signed URLs.

Episode export artifacts are asynchronous, owner-scoped records with a bounded
lifetime. Their storage keys are derived from authenticated scope, episode, and job
identifiers rather than filenames. Applying their persistence migration alone does
not enable queue dispatch, artifact creation, or download routes. Processing uses a
bounded lease token and heartbeat; only the current lease may update progress or
write a terminal state, and an expired lease may be reclaimed without allowing the
older worker to overwrite its replacement.

The export worker reads only the immutable page snapshot stored with the job. Each
source image is limited to 20 MiB, all sources together to 64 MiB, and the produced
artifact to 128 MiB. Production object reads use bounded HEAD plus ETag-conditioned
Range GET validation for MIME, size, range, and image signature. Network failures,
HTTP 429, and provider 5xx responses are retryable; invalid keys, images, or
artifacts fail with stable sanitized errors. PDF and ZIP bytes are deterministic
for the same persisted snapshot, and artifacts are private, encrypted, and written
only to the server-derived job key. These worker and storage contracts do not by
themselves enable queue polling, API routes, or downloads.

Episode export runtime wiring is independently gated by
`EPISODE_EXPORT_ENABLED`, which defaults to false. When enabled, authenticated
create/status/download routes require personal ownership or active organization
membership with export capability. Creation commits the job and outbox before a
best-effort dispatch to `SQS_QUEUE_URL_EXPORT`, or the existing generation queue
when no dedicated export queue is configured; status reads and a bounded periodic
runner recover undispatched rows. The shared queue uses the deployed
`{job_id, job_type: episode_export}` envelope, and consumers also accept the
strict versioned export-job envelope. A dedicated poller refuses a shared queue
so it cannot acknowledge generation messages. Export never consumes credits.
Completed, unexpired artifacts are delivered only through an HTTPS URL lasting no
longer than five minutes or the remaining artifact lifetime. Expiry cleanup deletes
the exact server-derived key before marking it deleted and is safe to retry.

Chapter and episode deletion is serialized with generation and episode-export
admission at the episode boundary. The authorized target, descendant episodes, and
pages are locked and blockers are rechecked in the deletion transaction. Queued or
processing generation/export work, a completed export artifact that has not been
deleted, or a persisted generated page image blocks deletion with a sanitized
conflict. Scope-external targets remain not found. This fail-closed boundary prevents
workers, retries, credits, job history, and opaque S3 objects from being orphaned by
the story foreign-key cascade. A future durable asset-deletion workflow may replace
the generated-file blocker, but a database cascade alone must never imply S3 deletion.

Native push device tokens are encrypted with authenticated encryption before
persistence and are located by a separately keyed deterministic digest. Registration
is unique per user installation, and logout removal is scoped by both user and
installation. Persistence and internal services alone do not enable registration
routes, device permission prompts, or APNs / FCM delivery.

Push notification outbox rows snapshot only completed or failed generation-job
events with no cancellation request or cancellation timestamp, and reference
same-user token registrations without copying ciphertext. A failed state never
overrides cancellation evidence for notification eligibility. Account deletion
serializes with the token registry and cancels unsent deliveries before removing
tokens. Its write guard allows a previously active job to reach a terminal state
but rejects reactivating a terminal personal job after deletion starts. Explicit
terminal settlement takes the token-registry lock before the job-row lock, then
commits the terminal state, retry-count event snapshot, outbox, and deliveries in
one transaction. Retrying a failed job invalidates its unsent failed deliveries
in the same statement. Lease-based delivery and provider dispatch must still be
verified before push delivery is enabled. The release candidate includes the
authenticated registration routes, leased delivery repository, injected APNs/FCM
providers and a bounded non-overlapping runtime maintenance loop, all gated OFF
by default. It rechecks recipient, token, deletion and job status before sending.

Account deletion is independently gated by `ACCOUNT_DELETION_ENABLED`, which
defaults to false. The authenticated API accepts no user, identity, subscription,
or storage identifier from the client. It blocks a sole active organization owner
and active personal generation/export jobs, requires explicit acknowledgement for
personal subscriptions, store billing, and assets, then checkpoints exact Stripe
subscription cancellation, exact personal S3 object deletion, personal-data
anonymization, and Cognito disable/delete. A dedicated bounded recovery runner
reclaims stale or retryable requests with a fencing token and backoff.
The claim transaction rechecks acknowledgements against subscriptions, store
billing, and assets that may have appeared after preview. Completion removes raw
subscription and object-key checkpoints while retaining only the keyed identity
tombstone required to prevent reprovisioning.
Each attempt starts at most 25 external steps and stops scheduling new external
work after 15 seconds; a normal continuation releases its claim without increasing
the failure backoff. Cognito and S3 commands also have a 30-second abort timeout.

Personal works, personal upload records, push tokens, balances, and direct
identifiers are removed. Organization works, organization billing, organization
audit/usage data, and statutory or anti-fraud billing ledgers remain attached only
to an anonymized user anchor. Store and Stripe events received after deletion
starts are deduplicated as provider records but cannot restore personal credits or
plan entitlements.

### Permanent work deletion (2026-10-12)

Permanent work deletion is separate from account deletion. DELETE /api/works/:id
requires personal ownership or active organization edit-work permission and an
explicit Mobile confirmation that the work, chapters, episodes and owned images
will be erased. Admission defaults OFF through WORK_DELETION_ENABLED. Existing
receipts, mutation guards and recovery remain active when admission is disabled.
The API returns a durable 202 receipt, or 200 for a completed repeated request;
scoped GET /api/work-deletions and /api/work-deletions/:id recover its status.
An uncertain network response never causes an automatic second DELETE.

Migration 050 adds the work deletion journal, exact owned asset manifest and
synchronous storage-operation journal. All current runtimes require its physically
attested schema before serving, including while new deletion admission is OFF.
Deletion locks the work, rejects active generation/export or unresolved external
writes, snapshots authorized resources and freezes further admissions/edits.
Pending works are hidden from normal lists and detail/image URL issuance. The
bounded recovery runner erases exact owned S3 keys, all versions and delete
markers; state-copy v2 requires verified work-scoped fencing with the current
request token. Unknown legacy writes block completion rather than becoming safe
through elapsed time. Only verified cleanup permits the final graph cascade. Ownership is established
from the frozen work graph and retained attributable resource history, including
images confirmed by former organization editors. A key whose historical resource
and ownership evidence have both been lost cannot be attributed to this work;
the deletion operation does not erase unrelated or unproven bucket objects. Known
unresolved ownership or writes remain blocked for reconciliation. Completion
scrubs raw work/image content from retained journals while preserving minimal
receipt, fencing and billing evidence. Billing ledgers, receipts, balances, user
accounts and unrelated works remain.
The versioned staging bucket needs DeleteObjectVersion on its objects and
ListBucketVersions/GetBucketVersioning on the bucket; production scope is excluded.

## 6. Generation jobs

Long-running page, entity, page-skeleton, and story-autofill work is represented by
`generation_jobs`. Active jobs use `queued` or `processing`; terminal jobs use
`completed`, `failed`, or `cancelled`. Active-job uniqueness prevents duplicate work
for the same resource. SQS visibility, provider timeout, retry classification,
recovery, cancellation, and credit refund must remain coordinated. Job lookup and
cancellation are scoped to personal ownership or active organization membership.
New episode/page generation jobs and failed-job retries acquire the same
transaction-scoped episode admission lock used by story deletion, then revalidate
the authorized target before entering an active state.

An image worker owns at most two generation attempts for a single claimed job.
For pages, the pre-render audit and image rendering share this budget; a validated
audit is reused when only rendering needs a retry. The first transient,
invalid-audit-output or unusable-image response is retried automatically; only the
final failure follows the existing failure/refund path. Image HTTP clients retain
one transport attempt so retry layers do not multiply this budget. Cancellation
is checked around each attempt. Readiness, authorization, model and credit gates
remain authoritative. Successful image bytes are never rendered again after a
storage or result-commit failure. Processing jobs are not reclaimed for rendering;
existing stale-job recovery still fails and settles that job. Internal failure
logs identify the stage and an application-owned reason, never authored content,
provider response bodies, credentials, or signed image URLs.

Missing-image bulk generation uses a durable `generation_batches` parent and
ordered items added by migration 055. It is opt-in through
`GENERATION_BATCHES_ENABLED` (default false), requires existing quotes, durable
SQS/S3 and the forced GPT Image 2.5 snapshot, and introduces no new image job
type. Web and Mobile show the exact missing targets and maximum total credits
before acceptance. Character acceptance also explicitly authorizes confirmation
of each generated base and state reference. Character bases precede dependent
states; existing confirmed references and generated page images are preserved.
Page batches offer color and monochrome for missing pages only.

Image generation controls belong to the selected page's generation area, not
the page thumbnail list. Show single-page color and monochrome generation first,
labelled as the recommended action, followed by missing-image batch generation
in both styles. Keep single-page confirmation/reopen controls separate. Moving
the controls does not change either quote path, draft saving, authorization,
credit acceptance or batch recovery; a selected page's readiness does not replace
the batch's own admission checks. The page list retains selection and image zoom.

Each child retains the existing immutable quote, authorization, capacity,
transactional credit and refund checks. Acceptance uses a stable idempotency key;
lost responses are recovered by reading the same batch. Progress survives screen
and process restarts. Input or price changes require review; credit/capacity
pauses require explicit resume. Cancellation stops further admission and uses
the existing active-job cancellation flow. Reads never admit or charge a child.
Batch enablement requires `GENERATION_JOB_CANCELLATION_ENABLED=true` in both API
and generation worker. A cancelled parent fences undispatched child quotes;
worker recovery completes pending child cancellation and settlement after a
process restart. Completed images remain unchanged and refunds remain idempotent.
Queue retry reuses the same accepted quote/job without another admission or charge.
Queue failures log only fixed failure codes and stages, never authored content.
Serialize a batch child's final queue send with parent cancellation. Bound the
SQS request by an abort signal and perform worker warming after releasing the
database lock. Recovery prioritizes actionable cancelled children without letting
an already-stopping child indefinitely block later batches.
The worker advances bounded batches under its existing task protection, keeps
the shared twenty-minute warm lease, and distributes progress across concurrent
batches. Confirmation claims are fenced against duplicate coordinators and
recheck ownership, cancellation and the approved input before committing.
An indeterminate state-reference copy or settlement remains a recoverable
confirmation, not a new image job. Expired confirmation leases may reclaim the
same item/job under a new token, with at most three recovery claims; stale tokens cannot
publish. Authorization, input changes and exhausted recovery require review.

Deploy pre/post-055-compatible code to all services with batches disabled before
applying migration 055. Enable only after exact schema attestation; retain a
compatible flag-OFF rollback image. Existing single-generation APIs and released
frontend clients keep their existing contracts. Old backends may report no batch
capability, in which case the new frontend retains the existing controls.
Before enabling batches, prove that the generation worker can assume both exact
state-reference image-create and recovery roles, and that the image-create role
trusts that worker. Keep conditional-write storage policy and permissions
boundaries intact. The staging patch builder is
`ops/staging/state-reference-batch-permissions.mjs`; it makes no AWS writes.
The recovery role also needs `s3:ListBucket` on the exact assets bucket to
distinguish an absent object (404) from inaccessible storage (403); this grants
metadata inspection and does not expand object read/write/delete permissions.
The same permission preflight is a production release gate, not authorization
to change production infrastructure from a staging rollout.
Also verify `sqs:SendMessage` for the exact generation-worker task role and
generation queue: API-role permission alone cannot dispatch later children.
`ops/release/generation-batch-dispatch.mjs` validates the resolved API/worker
flags and IAM simulation evidence and builds an exact-queue-only policy.
Batch-specific dispatch SQL remains absent with the feature OFF for pre-055
rollback compatibility. Web retains the latest cancelled batch and refreshes
completed child images during partial progress without discarding resume keys.

Mobile page quote preparation and acceptance acknowledge the exact editor revision
whose save completed. A delayed React commit cannot require a second tap; edits or
scope changes during an awaited save/read still reject the stale operation. Price
confirmation and server-side quote revision checks remain mandatory.

Generation and regeneration both create a new result from the current saved inputs.
A previous generated page image is not an implicit image reference. Confirmed entity
reference images are explicit subject-consistency inputs.

Reference deletion preserves the released-client contract by default: a DELETE
without `latest_confirmed_only`, or with `latest_confirmed_only=false`, promotes
the first remaining gallery image when the active primary is deleted. New clients
send `latest_confirmed_only=true`; only that opt-in clears the active primary,
returns the character to draft, and keeps historical gallery images solely for
explicit provenance until a new confirmation selects the next primary. Clients
using the opt-in must not fall back to gallery order when a primary is missing.
The query accepts exactly one `true` or `false`; other or duplicate values fail
validation. Deploy the backend before opt-in clients. An opt-in request sent to an
older backend is accepted but ignored and therefore retains the legacy fallback.
The same query negotiates reference-set reads. A GET without the query, or with
`latest_confirmed_only=false`, projects a stored `primary_ref_id=null` plus non-empty
history as the released empty presentation (`primary_ref_id=null`, `status=empty`,
`reference_images=[]`) without mutating the database. A GET with
`latest_confirmed_only=true` receives the full `partial` set and historical gallery.
Primary-present and truly empty sets are identical for both clients. This keeps old
thumbnail and state UI aligned with server-side generation while preserving gallery
and named-state provenance for new clients. A previously cached old-client response
may remain visible only until its normal refetch. New clients apply the opt-in to
both DELETE and GET. The response schema, existing authorization and state-reference
retention checks remain unchanged; no migration or versioned endpoint is required.

Page image prompts preserve the registered character, nonhuman, or object type.
Objects use reference silhouettes, proportions, component counts and connections;
human anatomy or expression instructions must not be applied to them. Holder,
use, support, and contact relations take precedence over independent object
position/facing assignments; explicit authored composition remains authoritative.
Relative scale follows saved height, body proportions, object dimensions and
consistent perspective, with explicit fantasy/miniature/state changes preserved.
Shared identity definitions and visual integrity rules are stated once, while
authored actions, dialogue and composition remain intact. The provider boundary
reinforces this policy before the final monochrome and numbered-layout constraints.
The final prompt is limited to 32,000 Unicode code points: omit an overflowing
optional plan as a whole, or fail before the provider call when the base exceeds
the limit. Persist only its SHA-256 and UTF-8 byte count as additive diagnostics.
The shared visual policy lives in `src/services/page/PageVisualPolicy.ts`.

Pre-render scene integrity (2026-11-01): selected-state descriptions and confirmed
state references govern the affected panel's appearance; page-wide base anchors
must not override those changes. Nonhuman movement uses the confirmed anatomy,
including intentionally authored transformations, rather than inventing human
limbs. Authored holder/use/contact relations continue to take precedence over an
object's independent position/facing fields.

A separate scene audit runs after the exact quoted or resolved reference images
and optional plan are available, before the image renderer, for both standard and
thinking jobs. It assesses whether the whole authored scene is drawable using
those references and the saved panel map. Its bounded structured directives may
reinforce existing panel subjects, reference/state precedence, locomotion,
interaction, object integrity and perspective; they cannot introduce characters,
states, holders, dialogue, coordinates, or a rewritten plot. Ambiguous visual
judgments remain uncertain and do not reject intentional fantasy. Invalid targets,
invalid structured output or unavailable audit execution stop before rendering
through the existing failure/refund path. Cancellation is checked around the audit.
Audit guidance is mandatory prompt content, retained when an optional plan exceeds
the existing prompt limit. No completed image is audited and no post-render
quality-based regeneration is introduced. API/UI, generation prices, migrations,
quoted input immutability and existing saved images remain unchanged.

Scene audit v2 offers only application-generated directive IDs tied to valid
panel/assigned-entity combinations. The model selects IDs; it cannot invent panel
or entity identifiers, empty subject lists or invalid subject counts. Selected
IDs are deduplicated, mapped back to domain directives and validated again. Empty
clear/uncertain results retain their meaning. Unknown IDs or malformed output
remain failures subject to the shared two-attempt image-worker budget.

Mobile state-preview availability follows the persisted primary character image,
not the reference-set image count. A matching Mobile-compatible confirmed primary
image is sufficient even when one or two images leave the set `partial`. Missing
or unmatched primaries and unconfirmed candidates remain unavailable; capability,
authorization, saved-input revision, active-job, and explicit quote acceptance
checks still apply.

When a state-preview job completes, Mobile initially selects its first valid
generated candidate so the user can confirm it without an additional selection
tap. Confirmation remains explicit. Polling, candidate reordering, and late
responses for another state must preserve the user's current manual selection.
Selections are scoped to workspace, character, state, saved revision, and job;
expired or missing candidates cannot remain confirmable.

Web and Mobile import validate local access and actual image bytes before upload.
Version 1.0.14 accepts raster sources up to 20 MiB: JPEG/JFIF, PNG, WebP,
HEIC/HEIF, AVIF, GIF (first frame), BMP and TIFF. JPEG, PNG and WebP at most
5 MiB keep their bytes and use the detected MIME; other accepted inputs become
a JPEG cache copy (quality 0.9, maximum edge 4096 pixels). TIFF decoding is bounded to
40 megapixels; metadata and pixel ranges are checked before decoding.
Web HEIC uses a local Blob worker under the static CSP without unsafe evaluation;
Mobile uses native decoding, with a local TIFF decoder. RAW and SVG are excluded.
The original is never changed or deleted. Converted JPEG bytes, signature and the
existing 5 MiB upload bound are revalidated. Unsupported containers and failed
conversion remain local failures before upload, quote acceptance, or charging.
Cancelled or stale preparation results cannot start an upload; only generated
cache copies are cleaned up. Local selection, format, size, conversion, and file
access failures are distinct from loading a submitted analysis job. The server
still verifies actual bytes, MIME, size, and storage identity using the existing
JPEG/PNG/WebP upload contract. Analysis starts only after explicit quote
acceptance. Updated Web/Mobile imports also confirm the exact uploaded candidate
after successful analysis; their quote explains this automatic confirmation.
Unchanged draft fields may receive analyzed suggestions, while later user edits
are preserved. Changed drafts require an explicit image-only continuation. Web
creates and binds a draft candidate before confirmation; Mobile saves its target
before import. A successful create is retained across binding recovery. An unknown
create/confirmation outcome requires read-back rather than repeating that write;
the existing confirmation endpoint is not idempotent. No analysis or image
generation is repeated during recovery. Existing clients keep their endpoints and
DTOs. Version 1.0.8 must not receive an OTA update requiring the native image
conversion module.

The December 2026 internal APK includes a local Android Downloads module. Android
10+ PDF exports publish directly in MediaStore Downloads after a complete copy,
without a folder chooser or broad storage permission. Partial writes are deleted;
only bounded, verified PDF files in the app's cache/files directories are accepted.
Android 9 and earlier retain SAF, and iOS, image and ZIP exports retain their
existing behavior. The module ships in a new APK on an isolated internal channel;
it must not be delivered as JavaScript-only OTA to a runtime lacking the module.
One reader export action automatically saves the completed PDF once. Explicit
retry reuses a completed job; ambiguous creation retains its idempotency key.
Transfers have a finite deadline and expired jobs offer explicit recreation.
Shared-queue exports retain generation-worker capacity while unexpired queued or
processing exports exist. This predicate is disabled for dedicated export queues
and feature-OFF deployments; older schemas retain the generation-only predicate.
Page skeleton refresh with preserved page IDs retains each page's exact
`layout_config.style_reference`, including explicit clears and compiled metadata.
Updated clients save draft style before autofill and restore surviving pages before
dispatching autofill; later edits and per-page overrides remain scoped to their page.
The reader's enlarged, centered bottom controls sit above the tab bar with 12 dp
spacing; the tab bar owns the bottom system inset.

The October 2026 model migration is limited to provider routing and reasoning
settings. The rollbackable balanced_v2 episode profile retains GPT-5.6 Terra with
medium reasoning for beat planning, uses GPT-6.1 Sol with low reasoning for state
extraction and the existing single audit, and GPT-6 Luna with low reasoning for detail.
The same synthetic 16-page fixture took 158 seconds for a Sol beat request versus
39 seconds for a Terra beat request, so the proposed beat-model change is withheld. Legacy and balanced_v1 retain their prior routing.
Image import analysis uses GPT-5.4 Mini without reasoning; already accepted GPT-4o
analysis quotes retain that exact provider model. Output schemas, source/state
ownership validation, bounded retries, atomic saves, credit prices, image rendering
and client contracts remain unchanged. Verification covers exact request routing,
old accepted-quote execution, 16-page state continuity and existing failure/refund
paths before rollout. This change branches from the submitted mobile release HEAD
to preserve its fixes that are not yet on main.
Story-to-page autofill plans beat ownership across the complete episode before
expanding the existing pages. The normal path first requests the full-episode beat
plan once. Beat and outline response schemas retain a compatible episode-processing capacity of 32, not the per-page panel limit (8); every existing page must remain covered exactly once. This processing capacity is separate from the new/increased episode page limit of 20. Only a confirmed beat structured-output capacity failure activates the
existing compact outline and segmented ledger fallback; page count or an estimated
pack count alone must not add those provider calls. Other failures retain their
existing bounded retry/error handling and do not activate capacity fallback. Detail compilation uses adaptive, consecutive page
packs sized by estimated structured-output cost; it must not use a fixed three-page
split. A page is never split between packs, and a pack may contain the full episode
when it fits the safe output budget.

Detail provider text and panel-order limits match their receiving Zod bounds. Only
blank optional text fields already admitting null are normalized to null; meaningful
text is not truncated. Required dialogue, UUIDs, reference ownership, known targets
and array bounds retain their existing validation and finite retry limits.
State ledgers and detail provider schemas represent the default state as JSON null,
never a label in a UUID field. The provider state-ID schema accepts UUID or null;
unknown UUIDs still fail the existing authorized-reference validation.
Episode detail generation and audit repairs receive the same server-derived
assignable entity/state catalog: authorized scene-state pairs plus library states
with a current ready reference image. Preserve the existing scene-only legacy
contract; do not infer reference readiness from a missing library entry. Explicit
empty catalogs restrict provider state IDs to JSON null; nonempty catalogs restrict
them to listed IDs or null. After entity-alias decoding, validate the entity/state
pair inside the existing bounded structured-response attempts, with bounded
correction feedback and cancellation checkpoints. Require an explicit state_id
when a catalog is supplied; never silently replace an omitted, unknown, or foreign
state ID with null. Omitted catalogs retain the old internal
compiler contract. The final context and locked-save checks retain the same pair
ownership rules. This does not change automatic visual fallbacks, explicit V1
blocking, OFF behavior, or existing manual-state preservation.

Story-autofill workers prioritize an editable, persistable result over exact
speaker attribution. For this worker path only, detail and audit compilers use
one complete-episode, server-issued entity-reference table across every page
pack; provider aliases are decoded to authorized work entity UUIDs before the
ordinary output validators run. Invalid or missing dialogue speakers may be
resolved to an existing authorized speaker. Dialogue text and type, visible
entity assignments, state assignments and image references are preserved by this
speaker-only repair. Narration retains a null speaker. An empty authorized cast
never causes a fabricated ID or an unowned entity to be saved.
The original detail draft is resolved and context-validated before the audit;
audit dialogue repairs undergo the same resolution before validation. Residual
duplicate dialogue is recorded as bounded operational quality feedback and does
not reject an otherwise valid worker autofill. The existing optional audit repair,
single-audit budget, page/panel counts and ordering, scene/entity/state ownership,
source/state validation, cancellation, input fingerprint and atomic job/graph
commit remain enforced. Editing, image-generation readiness, quote/credit and
preview-confirmation contracts are unchanged. Callers without the worker's
completion-first option retain their existing behavior; this is not a provider
outage fallback or permission to report an unsaved result as completed.

For a complete original-page mapping without character-state opt-in, bounded
original-source requirement extraction replaces the existing beat-plan pack calls.
Source extraction v11 uses consecutive packs of at most four complete pages;
multi-page packs contain at most forty nonblank source units. A single page is
never divided and retains the existing input and output byte ceilings even above
forty units. Every trusted unit remains present exactly once across the packs.
Blank units remain in the trusted extraction trace, but the provider catalog contains
only nonblank units in trusted order, numbered consecutively from one. Each source
request constrains unit ordinals to that exact catalog and requires exactly one
requirement per nonblank unit. Decoding uses the same catalog; duplicate, missing,
foreign and invalid fragment references are rejected before detail or persistence.
The provider wire represents each ordered obligation as one strict ob object
with required event, result-or-null, condition-or-null and page-end boolean fields.
Missing fields, old parallel-array wire records and provider ordering fields
are rejected; no defaults or inferred values repair an invalid response. The
compact parsed wire JSON has an independent 32,768-byte limit. A lossless
projection of its explicit values is then checked by the existing canonical
parallel-array schema and 24,000-byte limit. Canonical admission still uses
315 bytes per record, preserving the existing single-page capacity. The larger
wire bound covers object encoding overhead and does not expand semantic capacity.
Source extraction uses low reasoning effort only when the selected profile leaves
effort unspecified; an explicit profile effort remains authoritative. Beat, outline,
detail and audit effort are unchanged. The source compiler cache version changes
with these provider-input or effort policies; models, timeouts, semantic validation
and atomic persistence remain unchanged.
It assigns globally unique opaque fragment IDs across all lossless source units.
Each nonblank unit lists its complete trimmed text first, followed by deterministic
exact clause and quoted-body fragments derived from trusted UTF-16 spans. Provider
output may select only a fragment listed for that same unit; unknown IDs, IDs owned
by another unit, legacy numeric ranges and legacy colon locators are rejected.
The server restores the trusted span exactly and does not clamp, combine or fall
back to another fragment. Extraction preserves authored quotes, ordered
prerequisite/result obligations and page completion boundaries. Global meaning ownership remains
global; extraction pack assignment does not make it a page-visible event. Every
global requirement carries its complete trimmed original unit in context. Empty
or partial context is rejected before detail or saving. This checks literal
transport only, not semantic fidelity, and remains inside the existing continuity
V3 gate. Its parsed environment default is true; actual deployed settings must
be checked separately. Every extraction pack's escaped input brief is
checked against the 32 KiB source-input bound before the first paid call, and the
compact response record and envelope bounds are checked independently. The
resolved internal requirements use an extraction-derived byte ceiling for the
permitted exact-source copies and bounded metadata, with an absolute 2 MiB
ceiling. Pack and merged requirements use the same derived validation; compact
canonical limits remain unchanged. Detail
output allocates page-owned requirements to panels before writing panel fields.
Placement validation checks structural coverage and prerequisite order, not semantic
fidelity. Source record order does not itself create a temporal dependency.
After-relations represent authored event order or actual causal prerequisites;
continuing, negative, spatial or framing constraints can govern earlier and
later panels and have no after-relation unless their onset is explicitly authored.
Such constraints never create a prerequisite for an unrelated subsequent event.
For same-page dependencies all predecessor panel orders must be at most every
successor panel order; equality permits an authored sequence inside one panel.
The provider-only classification remains a semantic judgment and requires actual
source-to-draft review; structural placement success is not acceptance proof.
Source extraction requires an explicit event, spanning-constraint or global
classification in every provider record. A spanning constraint preserves the
complete trusted original unit, remains mandatory in page placement and audit,
and carries no event/result/conditional-obligation arrays. Its required-by-end
flag means satisfaction of the depiction constraint; it is not a temporal event
endpoint. Temporal edges involving a spanning constraint or global context are
rejected before detail generation, rather than silently removed. Actual event
edges retain the same order validation. Unsupported compound completion edges
are not invented from an instruction such as "during"; its original clause and
ordered obligations remain source authority. Unknown kinds or ownership mismatch
fail closed. Older internal fixtures may omit the kind with their previous
event/global meaning, but provider output must supply it. Model classification
and live audit quality remain separate acceptance gates. Compact record admission
now includes the added classification bytes; all source/input/decoded bounds and
lossless coverage remain enforced.
Source order is server-owned and restored from the trusted extraction unit
identity within its owning page or global source. Provider record order and
provider-authored numeric ordering cannot reorder the source. The source provider
schema does not include an ordering field; shuffled records are mapped to their
exact source units before coverage, fragment ownership and temporal validation.
Unknown, missing or repeated units remain errors. Explicit event prerequisites
retain their existing strict order checks. The compact record bound is 315 bytes
with the redundant ordering field removed; input and decoded limits remain.
Normal and repair detail calls retain the same complete requirements.
Detail prerequisite placement validation runs inside the existing two logical
structured attempts. Only a typed same-page panel-order failure can use the
remaining attempt with at most 1,024 bytes of server-validated IDs and numeric
orders; raw provider prose and errors are never echoed. It retains the complete
original brief, schema and output limit, and runs the cancellation checkpoint
immediately before the correction request. Structured and placement correction
share this same limit. Impossible future-page prerequisites fail before any
provider call. Underlying transient HTTP retries remain unchanged; two logical
attempts are not a production guarantee of two HTTP sends. Every correction
must pass the unchanged placement validator and continue through the existing
semantic audit and saving policy.
Unsupported mappings or capacity take the complete legacy path before any paid
call; a paid extraction failure does not start an additional legacy compiler call.
Requirements and placements are internal and are stripped before public saving.
Existing opt-in character-state compilation, cancellation, atomic save, prices,
HTTP contracts and the semantic soft-save policy remain unchanged.

Episode detail provider output declares a non-null entity assignment array for
every panel. An explicit empty array means no character is visible in that panel;
fallback must not repopulate it. Omitted assignments in legacy/internal suggestions
retain the existing character list. Applying an explicit empty list clears existing
assignments atomically, subject to the existing manual-state preservation/conflict
policy. Close-ups, off-panel viewpoints, and exterior cutaways may legitimately have
no visible entity.

Source omissions, dropped ongoing actions, and visible-entity contradictions are
repairable semantic findings when a safe field patch restores the input story. They
use the bounded repair passes below; they do not add a new persistence-blocking gate.

Explicitly authored dialogue, narration, and caption text are copied without
shortening or paraphrasing, with the source's unambiguous speaker and dialogue type.
Narration retains no speaker. Quoted names, titles, or labels
are not automatically dialogue. A bounded beat ledger keeps an exact line when it
fits, otherwise a source locator; it must not supply a shortened replacement quote.
The source takes precedence over a conflicting outline or ledger. Detail and audit
compare each action's prerequisite, execution, immediate result, and stated order
against actual panel fields. Missing or altered authored dialogue and action steps
use the existing field-level repair contract and semantic soft-save policy.
Compression preserves explicit decision bases, prerequisite or transition actions,
completion boundaries, negative or continuing constraints, and final viewpoint.
An authored completed action must not become stopping immediately before it.
Visible situation and composition agree with entity action metadata; poses outside
the fixed enums use the existing custom action. The auditor repairs contradictions
through the existing fields without adding a new save-blocking condition.
Chapter/episode arc summaries, page purpose, continuity, and generated ledgers are
planning context, not authored display text. A successful episode detail compiler's
omitted dialogue receives no generated fallback; existing manual-field preservation
still applies. Server fallback must not turn this context into speech, thought, or
narration. Explicitly authored display text in the full source
and provider-supplied dialogue remain subject to the existing source-fidelity audit.
The audit reviews the full episode source. Legacy single-page fallback is unchanged.

The episode auditor uses compact audit-specific instructions while retaining
full-source fidelity, cross-page continuity, exact authored dialogue and speaker
identity, and visible state/action consistency. Visual summaries do not repeat
dialogue bodies: COMPLETE DIALOGUE remains the single complete ordered
representation. Page ownership and direct panel-field references remain explicit.
This does not compact or rewrite persisted authored text.
Internal audit request metrics contain only request kind, elapsed time, bounded
status categories, input/schema sizes and numeric provider token usage (including
reasoning and cache usage). Missing or invalid counters remain null. Source text,
provider output, identifiers and credentials are excluded; metrics failures do
not change response validation, retries or persistence. Models, reasoning settings,
token limits and the existing bounded retry policy remain unchanged.

When line-start page headings in the original full story map completely,
uniquely and in increasing order to existing page numbers, segmented beat,
detail and legacy audit inputs may also include the matching untouched contiguous
original page excerpts. Generated ledgers allocate pages; they must not restrict
the original facts to a compressed summary or reverse an explicit completion
boundary. Ambiguous or incomplete headings omit this optional local supplement
and retain the full-source input. Legacy audit supplements must fit the existing
input budget after full source, complete dialogue and minimum panel evidence have
been reserved; otherwise the supplement is omitted. This changes provider context,
not persisted story fields, API contracts or the semantic soft-save policy.

For service-selected source-owned audit inputs only, original source is displayed
once in a canonical ordered section: the untouched global preface followed by
every original page slice with its existing page identity. The duplicate full-story
display and repeated original blocks beside compiled draft pages are omitted.
Global and page source authority, raw whitespace and offsets remain bound to the
saved original; compiled pages refer to these displayed blocks. The complete source,
complete dialogue and minimum panel evidence are mandatory reservations. They
must fit together within the existing prompt limit or the compiler fails closed;
partial source display is never accepted. Source-owned draft page IDs must be
unique and match the complete original context page set; missing, extra or duplicate
draft pages fail before any provider request. Any internal source catalog describes only the original source actually displayed;
hidden text is not review input. Auxiliary proof catalogs are not requested by the
normal provider audit.

For that complete original-page mapping, detail and audit judgments omit the
generated beat ledger, its text plan and entry/exit/handoff constraints. The
original source, page identity and frame capacity, allowed scenes/entities,
and actual compiled or repair-draft panels with their purpose/continuity remain.
Service-derived internal ownership selects this mode; user text markers do not.
The audit input contains only visible source references in this mode,
never a hidden generated beat ledger. Source-owned audit source blocks are mandatory;
optional detail or legacy audit excerpt omission does not restore the generated
beat ledger. Ambiguous mappings retain the legacy ledger path. Opt-in validated
character-state transition ledgers and their saving workflow remain unchanged; this omission applies to generated story-beat context.

The normal provider audit returns only accepted, issues, page_repairs and
panel_repairs. It compares the actual draft to the complete original and validated
state context, and supplies useful field-level repairs for content problems.
Source coverage, issue-grounding proofs and per-source-unit comparison output are
not required. Their bookkeeping and exact-quote errors must not cause a valid
normal audit to fail or consume another provider request. The normal input does
not request these auxiliary outputs or enumerate source-unit proof catalogs.

The detail provider schema mirrors UUID constraints for page, scene, assignment
entity, dialogue speaker, and source-placement page IDs. Nullable state/speaker IDs
use JSON null for absent references; names and string sentinel labels are never IDs.
Server context/ownership checks still independently reject unknown or foreign UUIDs.
The audit repair provider schema uses the same UUID/null constraints for scene, entity, speaker and state references, while page
targets remain enumerated from the known draft. Arbitrary gallery keys remain strings.

Schema, bounded strings and arrays, known page/panel targets, unique repair fields
and actual values for every changed field remain hard validation. Invalid typed
payloads use the existing structured-output retry and cancellation checkpoint,
at most two logical requests per audit pass with the existing output limit and
transport policy. A semantic issue without a patch, or a repaired expression that
mentions an old value in a negative explanation, is not a structural failure.
Actual content contradictions remain review findings. Missing semantic repairs do
not make unrelated valid repairs unusable.

The combined draft is reviewed for cross-page repetition, dialogue placement,
chronology, page handoffs, entity assignment, and editable visual fields before any
page or panel content is persisted. Review repairs are field-level patches: page and
panel identity, order, and panel count are immutable. Unknown identifiers or invalid
patch targets are rejected. Each autofill performs one semantic audit. The existing
structured-output retry remains bounded within that audit. The inline path applies
its validated field-level repairs once. If those optional patches contain an
unknown target, unavailable/foreign state or entity, or introduce a deterministic
contradiction, the inline path rejects the entire patch batch and validates the
original draft locally. Only an independently valid original draft may continue;
invalid original content, cancellation, unexpected failures, and locked-context
ownership/state/fingerprint checks still block saving. This fallback makes no
additional provider call. The legacy non-inline path recompiles each affected
chunk once. Both paths then proceed to local deterministic validation and
must not submit the repaired draft for another semantic audit. After bounded repair,
schema, identifier, structure, and deterministic cross-page duplicate errors block
persistence. Residual semantic-only findings, including patchless or mixed
patchable/residual findings, do not discard otherwise usable content. These
termination rules apply equally with or without a validated state ledger. State
references are still independently checked before saving and again under the atomic
planning lock; cancellation, authorization and concurrency errors remain hard.

On schemas with named entity-state variants, automatic state planning runs once
after detail generation and the existing single audit/repair have finished. Its
inputs are the original saved source and the final, unannotated panel draft; the
input fingerprint still covers the original locked context. Require a bounded,
nonblank literal source quote, a literal visible-change description within that
quote, and literal evidence from the final onset panel. Requests or predictions
of a change do not establish its onset. Persistent appearance changes are states;
ordinary actions, transient emotion and repeated base profiles are not new states.
Cast extraction, its coverage pass and episode-state planning share a narrative
persistence policy: clear injuries, missing body parts, sustained awakened forms,
putting on/removing/changing clothes, and aging are typical state changes. One
source mention can establish a lasting condition; repeated descriptions, explicit
duration and a minimum number of already drawn panels are not required, including
at the end of an episode. These examples do not limit other clear lasting changes.
One-panel lighting, shadows, reflections, flashes, sparks and passing wind effects
remain panel composition/effect settings. They are neither base appearance nor
continuing states, even if the source omits an explicit return-to-normal sentence.
Glowing eyes or hair can instead be a state when the story supports them as part
of a sustained awakening. Decide from context, not a glow keyword alone, and keep
source grounding without inventing unspecified attributes of an awakening.
Group linked traits of one condition (an awakening with changed eyes, or a
white-haired elderly form) rather than creating a generic state plus separate
attribute states. Keep independently continuing conditions such as injury and
outfit separate so that either can end without clearing the other.
Validation feedback uses the existing bounded structured attempts and cancellation
checkpoints. Do not move panel events after establishing their final boundaries.
Older automatic callers on pre-variant physical schemas retain their visual-only
contract, including auxiliary quote matching. Explicit V1 keeps its strict quote
and READY-reference contract. Entity, panel and state ownership remain mandatory.
Generated assignments may use a registered READY state owned by the assigned entity
even when it is not preassigned to a scene; unknown, foreign-entity and unready states
remain invalid. The plan uses each existing page's frame count as its story capacity
and carries scene character-state notes such as costume and injury through the global
continuity brief.

Episode autofill supports cooperative cancellation while queued or before the
atomic persistence gate. Once `commit_started_at` is set, cancellation is rejected
and the complete generated plan is written in one PostgreSQL transaction. The
transaction locks the authorized episode planning graph, rechecks the input
fingerprint, and applies page, panel, and entity assignment changes together so a
concurrent edit is not silently overwritten and a partial plan cannot be exposed.
Queued autofill carries its claimed job attempt into that transaction for every
repository schema profile. The commit marker, applying progress, page/panel writes,
job completion and notification outbox use the same transaction-scoped connection.
External job-control or progress callbacks must not run while the planning graph
is locked: work-deletion guards on those writes would otherwise conflict with the
caller's own work lock. Attempt, actor, organization, episode and cancellation
checks precede the commit gate; a conflict or failed save rolls the whole gate back.

State-aware episode autofill resolves original-source transitions to confirmed,
authorized entity-state IDs before the same atomic save. The existing V1,
continuity V3 and inline-repair gates must all be enabled. The additional
`EPISODE_STATE_AUTOFILL_DEFAULT_ENABLED` flag defaults to false; deployment
configuration may enable it without changing older request/response contracts.
An omitted request option uses that configured default. Optional
`state_autofill_enabled:true` enables automatic source-backed state application and false explicitly
disables it. This boolean cannot be combined with the existing V1 version/policy
options. New default or boolean-enabled requests update state assignments across
the episode when the user explicitly runs story autofill. Registered, ready states
continue until another registered state or an explicit return to the base state.
On named-variant schemas, source-backed changes without a usable registered state
are saved or reused as draft entity-state records, with their literal source quote
in extra_note, inside the same transaction as pages and job completion. Existing
base characters and state records are not overwritten. Reuse a draft when its
normalized appearance delta matches exactly and its source evidence matches or
substantively contains the same quote, even if its label differs. A broad shared
quote alone must not merge independent changes. These drafts have
no reference image, cause no image generation or charge, and never become
panel.state_id assignments until a usable reference is available. They use the
current authorized character reference and editable visual instructions instead.
Record their state IDs, final onset panels and source evidence in internal job
saved_state_changes metadata; preserve the older strict job response projection.
This metadata is diagnostic, not the sole persistence of the state or its visual
application. Existing user-authored state directives retain precedence and reuse
their already registered states without creating or rewriting them.
Strip only machine-generated appearance annotations from automatic compiler inputs
and apply the new final annotations after validation. Preserve unrelated authored
text. Keep continuing independent appearance deltas, end only the explicitly
replaced delta, and clear all deltas only at a supported full return to base or
registered-state boundary. A cosmetic overlay does not clear a continuing
registered state. Exact source grounding, known entity
and panel IDs, state ownership, reference readiness and the atomic input fingerprint
remain mandatory. Invalid or stale references are never written as assignments.
Older explicit V1 policies and an explicit OFF retain their request contracts;
`preserve_existing` still protects NULL and non-NULL assignments. The intent/origin
stays internal and is excluded from strict older-client job responses.

Authenticated `POST /api/jobs/:id/retry` accepts only a failed, retryable episode
story-autofill job. Personal ownership or organization `edit_work` scope is checked
before replay. It preserves language and original state intent/policy, captures
current authorized story inputs, and reuses existing admission, cancellation,
zero-credit and atomic-save boundaries. Mobile uses automatic state application
without an opt-in/overwrite checkbox or missing-state creation instructions when
capability is advertised. Other job retry flows are unchanged.

Mobile page editing selects pages through horizontally scrollable image cards.
New episodes and increases in planned or generated page span are limited to 20
pages per episode across API, Mobile and Web. Existing 21--32-page episodes stay
readable, editable and exportable; unchanged or reduced saved counts remain valid
without silently clamping drafts or deleting pages. Write-time checks use the
authorized current value inside the persistence boundary, including concurrent
legacy writes without revision fields. Skeleton acceptance records the new page
policy; jobs accepted before that policy retain their prior compatible capacity.
Existing page processing and response schemas must not be reduced to 20 merely
because the new creation limit changes.
The redundant page-number picker, previous/next buttons, swipe instructions and
manual page-confirmation controls are omitted. Switching pages initializes the new page's first saved
panel only after page-scoped data is available; a refetched empty cache is not an
authoritative empty page. Vertical scrolling, text entry, cancelled gestures,
multi-touch and pagination boundaries do not change the page.

The additive session capability `automatic_page_reopen_on_write` defaults false
for older servers. When advertised, explicit authorized writes to a confirmed page
reopen it within the same transaction and page lock as the requested write. Reads
and generation quotes never reopen pages; generating pages reject editor writes.
Failed validation or job admission leaves status, saved inputs and credits intact.
Existing confirmation endpoints remain available to older clients. Mobile uses the
Page-scoped structure command for deletion and reordering to preserve atomicity.
Character starting states are edited immediately before page story-autofill; dirty
states use the episode revision guard and must save before autofill is admitted.

Hierarchy browsing uses a single native modal with internal action/title overlays.
Cancel and Back close the topmost overlay, retaining the underlying list, and the
modal respects all device safe-area edges. Initial unusable reads and explicit
failed writes retain concise recovery feedback; cached refresh failures and
duplicate passive warnings do not occupy the editing screen. Input helper text
is omitted without removing validation, labels or dirty-draft protection.

Mobile page management initially selects the first page and its first panel after
the current episode's data becomes available. A newly completed story-autofill run
also selects that initial editable panel. Routine query refreshes must not reset
the user's subsequent selection, and stale responses from another scope must not
select a page or panel in the current episode. Empty/loading lists remain distinct
from authoritative loaded data; no phantom panel or implicit write is created.

Cancellation request metadata is paired, cancellation and commit start are mutually
exclusive, and a cancelled job carries ordered request, cancellation, and completion
timestamps. New writes are protected before legacy rows are validated. Production
invariants must report zero legacy violations before a later migration validates the
constraints or cancellation is generalized to additional job types.

Generation-job history hiding is a per-user display preference. It never deletes a
job, changes its status, cancels work, or mutates credits. Any future history write
must first authorize the job through personal ownership or active organization
membership.

Confirmed state-reference copies use a durable exact-key intent before storage
mutation and serialize confirmation with the user's account-deletion row gate.
Every new copy intent includes a unique attempt ID and an explicit unresolved,
succeeded, or not-dispatched state. An unresolved, legacy, malformed, or duplicate
attempt history blocks further copy admission for that job and personal deletion finalization,
even after database connection loss. Only a complete successful single-attempt
storage response or proof that this invocation never dispatched its own attempt
can settle that attempt; abort, elapsed time, object existence and another retry
are not settlement evidence. Failure to persist settlement remains fail-closed.
The intent and historical page-input references remain protected from image/job
pruning until an explicit cleanup or personal account-deletion workflow handles
them. Personal cleanup verifies storage-owner and entity scope and excludes
organization assets. Retaining these job records increases retention; expiry alone
must not erase the only deletion checkpoint.

Legacy note-only state assignments resolving to the same base reference image
share one billable image, prompt label, snapshot reference, and attachment.
Distinct confirmed variant images remain separate. Authorization and freshness
checks apply to every original assignment before this canonicalization.

Named page style references retain their bounded title, compiled interpretation,
rendering anchors and user notes. Visual style takes priority over generic
rendering defaults while character identity/reference mapping, authored story
and dialogue, panel order/count/layout, camera and composition remain fixed.
After prompt compilation, the worker deterministically restores the complete
named style section from the existing immutable compiler brief if omitted and
keeps an exact section only once. Direct draft and fallback paths retain their
existing style section; this does not add a provider call, audit, quote field or
new persisted contract.

Generation worker fast start is independently gated by
`GENERATION_WORKER_WARM_ENABLED`, default false. An authenticated, rate-limited
page preparation request reuses saved-input generation validation, ownership,
organization generate capability and available credits without creating a job,
changing page state, recovering jobs, or charging credits. Preparation failure
must not block actual generation. Existing clients also benefit from a best-effort
warm request after the durable SQS send; wake failure never invalidates an
accepted message or triggers a refund.

A server-configured scalable resource has a shared transactional warm lease.
Without a live lease or queued/processing work, minimum capacity is zero at
every hour. Preparation,
enqueue and work completion keep the minimum at one for twenty minutes. All
queued/processing generation job types prevent lowering the floor. The
controller serializes expiry and wake requests across API replicas and changes
only the minimum capacity; it does not directly set desired count or change
the existing maximum capacity.
Suspending AWS scheduled scaling is the explicit handoff that authorizes
adopting an existing minimum of zero or one. It refuses ownership while AWS
scheduled scaling remains enabled or dynamic scaling is suspended, and never lowers an unowned/manual higher floor.
API reconcilers retry failed updates while preserving the lease. Worker-side
ECS protection is acquired before processing, renewed during long work and
released only after the completion lease update is attempted. Initial protection
failure retains the message for retry instead of starting unprotected work.
Renewal failures are logged and retried without turning an already successful
job into a duplicate delivery; active-job capacity remains protected by the
controller floor, while prolonged renewal failure cannot guarantee ECS
protection beyond its existing expiry.

The existing worker scale-in protection remains authoritative and requires
`ECS_TASK_SCALE_IN_PROTECTION_ENABLED=true` when warm control is enabled. The
poller extends the shared lease after work settlement and before releasing its
existing protection. Protection is never layered or replaced by this feature.

Migration 052 adds only the operational warm-control table. Runtime attestation
validates its complete footprint before projecting it out of the existing
canonical and production schema profiles. First deploy code compatible with both
pre-052 and post-052 schemas to every API and worker with warm control disabled;
then apply 052, validate invariants, verify worker protection, suspend scheduled
scaling, and enable API warm control. API shutdown drains in-flight reconciles
before closing database connections. Existing SQS policies and their maximum
capacity remain the fallback. Native mobile clients benefit from enqueue wake;
shipping their preparation UI is a separate store release.

Rollback retains migration 052 and uses the compatible release image with warm
control disabled. First hold minimum capacity at one and preserve active work,
restore scheduled-scaling ownership, verify a healthy worker, then disable warm
control on API and worker. Restore the recorded minimum after draining active
work; disabling the flag alone does not reset the minimum. Original pre-052
images must not be restarted against the extended
schema. Model, pricing, API replica count and unrelated runtime flags stay intact.

## 7. Credits and billing

Text AI operations are free. Entity preview/import analysis and page generation use
the configured credit costs. Credits are deducted transactionally with row locking
and a ledger record. Failed chargeable jobs are refunded idempotently.

Personal credits and organization shared credits are separate. The active workspace
determines which balance is displayed and charged. Stripe webhook events, after
signature verification, are the authority for subscription and purchased-credit
grants. Browser return URLs never grant credits.

Mobile store billing remains disabled unless its server verifier, product allowlist,
credentials, and explicit feature flag are configured. When enabled, verified Apple
or Google evidence is authoritative and may affect only personal credits. Raw
StoreKit JWS values and Google Play purchase tokens are never persisted; keyed
digests identify purchases, provider events, and credit-ledger mutations behind
independent uniqueness barriers. Applying the persistence migration alone does not
enable a purchase route or grant credits.

Verified Stripe refunds and disputes are linked to the local payment and actual
credit grant, including the original monthly expiry. Successful refunds and lost
disputes recover available credits and record the remainder as debt; pending
refunds and open disputes hold paid generation without taking credits. Settlement
is cumulative, idempotent, scoped, and transactional with the ledger. Unresolved
historical grants remain held for reconciliation and retry. Free viewing, editing,
and exports remain available. Migration049 is required before this binary boots.
New clients opt in to balance hold/debt fields with X-Lyra-Credit-Recovery: 1;
omitting that header preserves the older response contract and never bypasses
the server-side paid-generation guard.

Personal monthly subscriptions retain prices of JPY 1,000 (Standard) and
JPY 3,500 (Premium), with monthly grants of 100 and 350 credits respectively.
These amounts apply to newly verified subscriptions, renewals and eligible plan
changes through the existing grant flow. Existing period balances are not reset
or retroactively topped up; historical refund recovery uses the recorded grant.
Free/signup credits, one-time packs, enterprise grants and generation costs retain
their existing contracts.

## 8. Input and output safety

Untrusted stored-image decoder inputs must have PNG, JPEG, or WebP magic matching
the claimed MIME and contain at most 20 MiB. Decoder paths also bound pixel count
where applicable; SVG composed internally from escaped text remains supported.

- Request bodies use bounded Zod schemas.
- SQL uses parameter binding.
- Uploaded images are restricted by MIME type and size.
- Direct image uploads use short-lived, single-use records bound to the user,
  optional organization and entity, MIME type, size, and a server-generated
  temporary storage key. Only a token hash is persisted.
- LLM structured output is schema-validated and quality-gated before persistence.
- Authenticated AI-generated content reports use a fixed kind and reason vocabulary,
  accept only an optional opaque UUID for correlation, and emit a privacy-minimized
  operational receipt without attaching prompts, generated content, images, email,
  tokens, or provider responses.
- Authenticated organization safety reports require active `view_work` membership,
  accept only the organization UUID plus a fixed target kind and reason, and emit a
  privacy-minimized receipt without accepting workspace content, target-user IDs,
  email, prompts, URLs, or other tenant data.
- Raw provider errors, credentials, connection strings, and stack traces are not
  returned to end users.
- External calls have bounded timeouts and retry only retryable failures.

## 9. Availability contract

`GET /healthz` is process liveness and must not depend on PostgreSQL or providers.
`GET /readyz` is service readiness and checks PostgreSQL connectivity. A readiness
failure returns a generic HTTP 503 response without infrastructure details.

The API must remain responsive while generation work is queued. Workers can scale
independently of the API. Queue depth, oldest message age, job duration, failure
rate, credit refunds, database capacity, and provider errors are operational signals.
Episode export supports a separate queue and worker process with its own
visibility timeout, outbox recovery and artifact cleanup. The current production
shared generation queue is also supported for compatibility; shared polling uses
the generation visibility policy and dispatches by the verified job type.

## 10. Verification gate

Every release must pass:

- Vitest and Bun test entrypoints
- PostgreSQL migration and deployment-invariant checks
- read-only release compatibility check for the intended backend-only or new-mobile profile
- backend TypeScript build
- frontend lint and production build
- Playwright auth and authenticated-console smoke tests

The CI database gate runs the general Vitest suite on PostgreSQL 16 and all
integration suites on PostgreSQL 18. The full Bun test entrypoint also uses
PostgreSQL 18. Exact production44 PostgreSQL 18 catalog fixtures run only against
PostgreSQL 18; they are not substitutes for generic integration coverage on
either supported version.

Canonical migration 049 attestation reads a validated server version in the same
transaction as its catalog; runtime readers use a read-only transaction.
PostgreSQL 16/17 require the complete
column nullability, types, defaults, non-native-NOT-NULL constraints and indexes;
PostgreSQL 18 and later additionally require the native NOT NULL constraint
names, validation state and definition hashes. Missing or invalid version
evidence, missing required artifacts and altered constraints fail closed.
Historical unexpanded schema tests use pinned historical credit modules; they do
not permit a candidate binary to start without migration 049.

Production deployment additionally requires runtime configuration validation,
migrations as a one-off task, healthy API readiness, worker rollout health, queue
inspection, and post-deploy log review.

## 11. Release compatibility additions (2026-10-01)

Server generation quotes pin actor/workspace, operation, current resource revision,
references, render style, model, quality, tariff and price. Acceptance atomically
creates the job, debit/ledger, target transition and dispatch intent. Receipts
reconcile uncertain responses without a new charge. Existing unquoted clients and
jobs keep their supported contracts; new Mobile paid flows require quotes.
GENERATION_QUOTES_ENABLED defaults to false until runtime acceptance is complete.

Unversioned generation-job history and detail preserve the four production Mobile
job types. Clients request `job_contract=v2` to receive `entity_import_analysis`;
history applies that type selection before pagination, and an unversioned import
detail/cancel request is not found before mutation. Active-resource and native push
eligibility remain limited to their existing job types. Safe nested page-image job
metadata accepts the bounded public provenance fields while omitting image locations.

Unversioned export status preserves the production Mobile flat DTO, including
episode, format, filename, progress and cancellation metadata. A completed artifact's
optional `download_url` is obtained through the existing scoped, audience-checked,
expiry-bounded download service. `export_contract=v2` selects nested progress/error
and `download_ready`; new Mobile clients explicitly request it. Blank filenames use
the existing safe default. Contract negotiation never changes ownership or image
delivery authorization.

Organization member, invitation, usage and audit-log lists preserve production
`limit`/`cursor` pagination with strict cursor validation and authorization on every
page. Usage totals cover the complete month independently of page size; legacy
unpaged response bounds do not truncate those totals. See
`docs/organization-pagination-compatibility-design-2026-10-02.md`.

Output provenance is adapter-sourced. Missing historical metadata has a separate
legacy policy from an unknown model value. Known Web-only output is blocked from
all common/Mobile display, saved-image and export paths. Dedicated Web delivery
requires a verified Cognito app-client allowlist, never a platform header. A
client ID shared with Mobile must never be allowlisted: enablement requires a
dedicated Web client and rejection tests with both old and new Mobile tokens. Hy4
image generation remains unavailable until its actual provider contract is known;
there is no substitution with an unrelated image model.

Standard OpenAI image generation must reject an assigned confirmed primary/state
reference with Web-only, unknown or conflicting provider provenance before job
admission or debit, and recheck before an image provider call. Flexible-generation
requests and references must never fall back to an OpenAI image model. An assigned character's
active primary remains subject to this check even when a named state provides
the rendered reference; a compatible state cannot bypass a Web-only primary. A new
preview does not replace the confirmed reference until confirmation; confirming a
standard compatible reference restores standard page eligibility without deleting
historical images. Unassigned characters and inactive historical references do not
block unrelated pages. The same input boundary applies to explicit entity-preview
sources and state-preview bases. Web identifies both providers and Web-only output;
Mobile retains standard generation and displays the Web-only notice.

The production source lineage differs from main. The release preserves its legacy
HTTP contracts and scheduled-billing, push, export, page planning and editorial
behavior while retaining candidate deletion/refund/ownership protections. Applied
001–041 migrations are immutable. The existing 046 bridge requires a full
write freeze, so it is not an eligible first rollout under the uninterrupted
operation requirement. The first legacy compatibility phase must retain the
physical schema, the attested settlement and terminal-push ownership, existing
billing and deletion workflows, actual export relations and old-worker job contracts.
An explicit, read-only validated persistence profile must be injected before
HTTP admission, queue consumption or recovery. Candidate startup attests the
required canonical migration, relation, column and definition signatures in a
bounded read-only transaction before starting writers. Automatic migration is
limited to a verified empty schema or known canonical lineage; namespace sequence,
enum, domain or application-function leftovers are not an empty schema. These
required signatures do not attest every possible hybrid schema or trigger-function
body and do not establish legacy production readiness. Unknown or hybrid schemas refuse
candidate startup while the old runtime remains available. Feature flags alone
are not proof that existing queries avoid absent columns. New capabilities may
remain gated; existing published capabilities must continue. Mixed old/new
writers and rollback with candidate-created records must pass on a representative
copy before production readiness. The 046 rename is a separate later proposal;
its old-image rollback restriction must not be applied to this first phase.

The observed PostgreSQL 18 production lineage contains 44 migration filenames,
including historical aliases, and is distinct from the artificial 38-migration
`legacy_2debe_v1` reference. The candidate `production44_pg18_v1` descriptor compares
all catalog rows and attributes (including function bodies, enabled triggers,
column defaults, namespace artifacts and migration history) against the locally
reproduced immutable 44-file fixture. This candidate retains physical page story
metadata and pre-variant entity states, while using canonical-named
`episode_export_*` relations, connected deletion and scheduled billing, and
application-owned refund and per-retry terminal notification paths. The legacy
38 trigger-owned notification and late-consume refund branches must not be selected.
Starting entity states and named state variants are rejected before their SQL.
Catalog equality and fixture repository tests do not attest the deployed binary,
all factory/query paths, mixed deployed writers, rollback or device behavior.
This profile remains unavailable through environment selection and production
startup; activation requires explicit admission/factory propagation, unavailable
capability rejection, and the representative-copy compatibility gates above.
For this candidate only, cancellation finalization may reconcile a job already
cancelled by the old writer. It locks balance before job, revalidates user,
organization, job type, retry count and cost, and applies only the remaining
ledger refund. Changed active/failed jobs are not settled. Direct reconciliation
tests do not establish runtime reachability: a bounded recurring scan for
cancelled jobs with outstanding debit is still required for mixed writers.
The pinned old consumer also remains incompatible with the observed uppercase
push error-code constraint and does not fence stale retry-generation deliveries;
these are separate activation blockers, not permissions to weaken constraints.

### Forward expansion of the observed production44 lineage

The production44_expanded_pg18_v1 persistence profile retains the original
physical page metadata and applies only the pinned forward files 040, 041, 042,
043, 044, 045, 047, 048, 049 and 050 to the exact observed 44-file lineage. The
resulting 54-file history and all physical catalog definitions must match
checkpoint 10.
File 046 is excluded. No table/column rename, removal, data rewrite or automatic
legacy admission is part of this expansion. The explicit
scripts/expandProduction44Schema.ts command verifies a known checkpoint,
uses a pinned-session advisory lock and owned migration lease, commits each file
with exact catalog re-attestation, and fails closed on unknown/partial artifacts.
Automatic runtime migration does not select or execute this expansion.

Runtime admission issues one frozen, internally verified proof before API
listeners, providers, recovery timers or queue consumption. The same profile is
propagated through page, entity, scene, story, quote/import and job factories.
The unexpanded44 profile is not an admitted runtime. Historical canonical047/048
catalogs remain classifiable evidence; the current binary requires the physically
attested 049 recovery and 050 work-deletion capabilities before startup.
048-dependent state capabilities also require an explicit capability check. Migration
048 advances legacy entity-state write revisions monotonically without replacing
the existing named/reference fields, preserving candidate confirmation CAS.

Cancelled debit recovery and per-retry terminal-notification recovery run on
bounded recurring scans. One active maintenance instance owns each run, and API
shutdown awaits cancelled recovery, terminal recovery, push delivery, account
deletion, export maintenance and HTTP completion before database close. Worker
shutdown also drains its recovery runner. The pinned old push consumer must be
replaced before admitting new job types or retry payloads; old-core rollback
retains the compatible candidate consumer until those records settle. Local
factory/native tests and shutdown tests do not prove real consumer handover,
representative-copy preservation, deployed dependency identity or device results.
Those remain mandatory before production readiness.

The release Mobile navigation has four primary tabs and nested creation steps.
All editing capabilities and stored values remain available; simple display
changes must not erase aliases, scene entities or unsaved fields. New state UI,
Google, quote and Web-only-delivery capabilities remain gated until their own
external and device checks pass. Detailed requirements, compatibility evidence and
remaining gates are recorded in the documents below, not inferred from test totals.

The compact Mobile creation shell retains Story, Characters and Pages and the
existing manual-save/dirty-navigation contracts. Embedded editors omit the credit
badge and redundant library header; the main tab navigator owns the bottom safe
area. Character-image wording is presentation only: reference-set API fields and
persisted image bindings retain their existing names and authorization.
The Mobile library opens the existing authorized work-create dialog in one tap;
ordinary hierarchy browsing never opens it. Pending/error hierarchy data must not
render as a successful empty list. Query scope and dirty-navigation guards remain
in force, and persisted-selection hydration cannot overwrite a selection accepted
in the current session. Selected library works use gold fill with dark text.
The library and authentication screens expose the persisted Japanese/English
switch and pass its language to Cognito Managed Login. Both the entry splash and
sign-in card contain the complete logo using its natural aspect ratio; display
changes preserve the splash timing and login workflow. Logged-in Assets,
Account and Guide omit the header credit badge. Billing
retains total, monthly and purchased credit balances with explicit labels; plan
controls use the existing native store catalog, verified receipt workflow,
restore operation and official Apple/Google subscription-management URLs.
Mobile edits admit generated pages as well as editable
drafts, while generating pages remain blocked and confirmed-page writes require
the advertised transactional-reopen capability.

Plans and credit packs are shown separately. Missing or disabled server catalog
configuration displays disabled purchase actions and a reason; it never grants
credits or redirects to a different environment. The staging Android package and
iOS internal-build bundle identifier are separate from production, so those test
apps can coexist with published apps. The dedicated TestFlight profile instead
uses the existing `jp.lyra.mobile` App Store identity, staging API/Cognito/scheme,
and `ux-review` channel. Its Web editor links also use the staging API origin.
The TestFlight profile supplies a separate validated marketing version, which
also determines its app-version OTA runtime, so an already published production
version does not block the new beta upload. Other profiles retain their existing
version. It does not publish production OTA updates or submit an App Review
version. Internal iOS builds target registered physical devices.
Staging needs its own store testing configuration before a real native checkout
can be accepted.
Tutorial content follows the same persisted language without resetting progress.
The Page editor places one story-autofill action immediately before its page list.
When there are no pages, it first creates the skeleton without applying the story,
then queues autofill only after completion for the same live episode/scope. A scope
change or unmount stops the automatic continuation; existing pages allow explicit
resume through the same action. Repeating autofill with existing pages reruns both
the page skeleton and story autofill. The authenticated
GET /api/story/page-skeleton-capabilities advertises preserve_generated_images;
the additive skeleton flag defaults false for old clients. The new Mobile sends
preserve_generated_images=true with overwrite_existing=true only after capability
verification and explicit overwrite confirmation. The server retains page IDs,
images and balloons, replaces panel/frame layout, and floors the page count at the
existing maximum page number. Active page/autofill jobs or an incomplete plan
reject the transaction. A server without the capability cannot overwrite through
the new Mobile action. Existing overwrite confirmation, saved-input
validation, quote acceptance, active-job exclusion and outcome reconciliation stay
in force. Hidden job-history content remains mounted so completion polling and
recovery do not depend on expansion. Page confirmation precedes image saving;
image preview retains its separate expansion, save and report operations.

The optional state-copy v2 protocol uses a durable non-cascading journal,
conditional image writes, retained ordinary markers and exact-version erasure.
Admission defaults OFF; recovery, read authorization and retention remain active
for existing v2 attempts when configured. Legacy unknown outcomes are never
converted to completed evidence. Personal finalization requires verified fencing
and original source cleanup before journal scrubbing; organization assets remain
under organization authorization. Actual storage policy/retention acceptance is
required before enablement. State-preview activation also enables v2 admission;
preview rollback closes new generation while retaining v2 admission, attestation
and roles for already-admitted candidates. Copy admission may close only after
proving no eligible historical candidates or installing a fail-closed guard; an
unconfirmed completed candidate without a journal must not fall back to v1.
See the local design and audit follow-up below.

New unsaved person forms show the six editable basic defaults selected by the
frontend design; existing blanks, imported suggestions, aliases and hidden fields
are not backfilled. Unresolved existing selections remain read-only until their
snapshot loads. Editor errors retain operation and local draft context. Successful
mutation receipts survive failed refreshes, while ambiguous state confirmations
retain an explicit unknown outcome through state navigation and reconciliation.
Read recovery never silently repeats a paid mutation. Targeted rendered-style
contrast is tested locally; native layout and accessibility acceptance remain open.

### Draft reference image binding (2026-10-05)

An entity image import without an existing entity returns an opaque, signed
entity-draft candidate token (v3). It binds user, organization (including personal
null scope), requested entity type, temporary image key and expiry. Existing
entity imports retain the entity-bound v1 token and continue accepting a locally
edited entity type before that entity is saved. Ownership and organization scope
are verified before paid import analysis; type editing grants no extra permission.

POST /api/entities/:id/reference-candidate/bind accepts only candidate_token and
returns only a bound candidate_token. It requires edit_work permission and target
ownership, and checks the draft token's user, organization, entity type, source-key
policy and expiry. Binding issues a v1 token for that target with the original
expiry; it neither renews the temporary image nor invokes provider, credits,
storage writes or DB mutation. Rebinding within the same scope and expiry is
idempotent and is not a single-use claim. Existing v1/base and v2/state validation
remain unchanged. Quoted import results retain the same opaque response fields.
No persistence schema changes or migration are required for this token addition.

Browser draft imports are kept in their original workspace/work/type until the
created entity is bound. Binding failure keeps the successful entity creation and
the candidate for retry; recovery does not analyze or charge for the image again.
The installed Mobile path does not adopt an unbound draft candidate after creating
an entity, so its prior restriction remains; existing entity imports remain v1.

Browser navigation and same-resource refresh preserve unsaved chapter, episode,
entity, scene, page-settings, panel and frame input. Cancellation never saves or
changes selection. Background loading and errors are not authoritative empty
lists. Remote removal retains local edits and requires an explicit selection;
revoked workspace access exposes local recovery for copying without restoring
server permissions. Save responses preserve later typing and omitted dirty fields,
and reject older known revisions. Panel assignment failure after metadata success
rebases only the successful data and prevents generation. Frame edits must be
saved before page generation; layout replacement and deletion preserve drafts
until a successful, explicitly requested operation.
Mobile frame updates use a dedicated write DTO containing only the strict route
fields. The read-only page_id returned by GET is never echoed into PUT. Local
frame dirtiness is measured against the last hydrated draft baseline, so a server
refresh alone does not trigger a save before story autofill. Explicit saves capture
the page, session, workspace and frame values at submission; later edits remain
local, and completion invalidates the saved page rather than the current selection.
A frame save failure prevents downstream design/autofill requests.
Frame records have no server revision field in the current API. The browser
checks the observed baseline at submission and refetches without adopting a late
response if that baseline changes. This client check does not add server-side
optimistic locking. An empty initial selection is not a disappeared record and
never replaces the current action's success or error notice. Initial scene or panel selection waits while a new local draft or operation is pending; unbound new input is also protected by navigation and beforeunload. A draft candidate
is retained with its original type when that type changes during import; changing
back reuses the candidate without another analysis.

## 12. Related documents

- `docs/Lyra_StoryAI_SubSpec.md`
- `docs/runtime-contract-readiness-design.md`
- `README.md`
- `migrations/`

- `docs/release-readiness-2026-10-01.md`
- `docs/release-feature-traceability-2026-10-01.md`
- `docs/release-ui-traceability-2026-10-01.md`
- `docs/generation-quotes-atomic-admission-design-2026-10-01.md`
- `docs/google-identity-link-readiness-2026-10-01.md`
- `docs/production-lineage-bridge-design-2026-10-01.md`
- `docs/production-billing-compatibility-2026-10-01.md`
- `docs/image-provenance-delivery-design-2026-10-01.md`
- `docs/editorial-layout-compatibility-2026-10-01.md`

- `docs/state-copy-fenced-recovery-local-design-2026-10-02.md`
- `docs/account-deletion-fenced-references-local-design-2026-10-02.md`
- `docs/release-readiness-audit-2026-10-02.md`

- `docs/mobile-new-character-defaults-design-2026-10-01.md`
- `docs/mobile-operation-error-context-design-2026-10-01.md`
- `docs/mobile-state-operation-outcomes-design-2026-10-01.md`

### Local release compatibility preflight (2026-10-02)

Run `bun run release:check --profile backend-only` for staged backend work,
or `bun run release:check --profile new-mobile` before distributing the new
Mobile client. The compiled artifact uses `release:check:prod`. The checker
requires the exact current canonical 001–048 inventory, or an attested
production44-expanded52 catalog and history, and evaluates existing data
invariants and v2 journal presence in one bounded repeatable-read, read-only
transaction. A supplied profile label cannot replace catalog attestation.
Malformed or missing database results fail closed. It never applies a migration
or changes feature flags. Historical 026 and 039/041 preflights remain specific
to their older schema boundaries and must not be run against current canonical
048 or the distinct production44-expanded52 lineage.

Backend-only permits quotes OFF; new-mobile requires quotes and the existing
paid page/entity/import operations, direct uploads, durable queue, GPT Image 2
and image storage, with local image fallback disabled. Optional state preview
may remain OFF. Any v2 journal requires complete recovery configuration even
with copy admission OFF. Enabling Web image delivery requires an explicit
inventory of every old/new Mobile Cognito client via repeated
`--mobile-client-id` arguments and rejects overlap with the Web allowlist.
Old/new Mobile may intentionally share one client; an empty Web allowlist needs
no Mobile inventory because dedicated Web image delivery remains disabled.

A passing check proves local declared compatibility only. Storage attestation,
client inventory and runtime configuration are not proof of actual remote
IAM/S3/Cognito/provider behavior, queue drain, migration lock duration, old
installed-client behavior or signed-device acceptance. Those remain separate
release gates.

### Isolated staging runtime

An explicit APP_ENV=staging uses NODE_ENV=production and the same database SSL,
authentication, CORS, storage, origin, timeout and generation infrastructure guards.
Staging must declare isolation, the actual runtime secret source and a current
production resource deny inventory; deployment binds LYRA_APP_SECRET_ID and
STAGING_SECRET_SOURCE_ID to the same dedicated secret and IAM denies production
resources. This metadata is not a replacement for IAM isolation. Stripe configuration
is either wholly absent (existing fail-closed adapter) or complete test mode only.
Only staging may omit the OpenAI key when all five generation gates are explicitly
false in the input environment and generation quotes remain disabled. Provider
operations then fail closed; production still requires a real provider key.

#### User-directed staging suspension

On 2026-11-24 the user required staging running costs and unsolicited restarts to
stop, and explicitly approved retiring `lyra-staging-20261003-db` while retaining
a final recoverable snapshot. Staging remains suspended until a new explicit
instruction to resume it. Ordinary implementation, testing, APK/TestFlight build,
and production release requests do not authorize starting or restoring staging,
raising ECS desired counts, recreating its ALB, enabling wake schedules, or
re-enabling scaling. Prefer local and CI validation while staging is suspended;
report any live-staging checks as unavailable rather than silently starting it.

Preserve the existing snapshots, saved image objects, authentication resources,
encryption keys, recovery configuration and production services. DB retirement
must request a final snapshot and retain existing automated backups. If the
stopped DB cannot be retired with its final snapshot, fail closed without starting
it or skipping the snapshot. Completion requires the final encrypted snapshot to
be available and the retired DB to be absent. RDS temporary stop and periodic
re-stop schedules do not meet the no-restart requirement. Retained data storage
can still incur fees; do not describe this suspension as eliminating every charge.

### Episode character suggestions and production notes

The authenticated character suggestion endpoint reads a saved episode version
in the actor's work scope. It returns editable suggestions with literal source
quotations, retaining multiple details such as a nonhuman character's
silhouette, colors and part counts. Match names and registered aliases across
the work, including cast from episodes other than the selected one. A match never causes an update to a
base character. Released clients can still save these suggestions individually.

The character editor on Web and Mobile also offers one action to autofill and
save the named cast of a saved episode. Capability discovery is scoped to
`GET /api/story/character-autofill-capabilities`. The action submits the saved
episode version to `POST /api/episodes/:id/character-autofill`. Inside one
transaction the server checks scope and version, creates the new cast together,
and appends distinct source-backed appearance changes to matching characters.
Ambiguous matches are reported for review. A repeated action preserves edits
to existing base characters and states. Explicit traits use the editor's stored
option IDs where they match. A compound description may supply more than one
selection. Store only the remaining source-backed details in free description.
Unmentioned fields stay empty. The returned character IDs open their ordinary
editors, including after reloading the work. The user can review each character
and separately request an image preview under the existing credit contract.

The autofill description reads "入力されたストーリーから新規キャラクターを抽出します".
Saved characters appear in the ordinary selectable character list only; autofill
must not add a second result-card list. Keep operation failures visible. Skipped
names and actionable source-backed appearance suggestions remain
available in an explicitly openable review-details area, collapsed initially and
shown only when there is information to review. Explicit field acceptance and
revision checks remain required for existing characters.

Saved episode cast autofill uses `gpt-6-luna` with low reasoning for extraction
and a second reconciliation against the full original manuscript. Keep literal
evidence separate from editor option IDs and validate both before persistence.
Resolve omitted subjects only when the surrounding text identifies one character.
Merge grounded appearance details from repeated mentions of the same character.
Track ambiguous ownership or conflicting descriptions internally without displaying
unresolved diagnostic quotations to users.
The model's proposed option ID is advisory. Validate the response structure,
then derive stored choices from grounded literal evidence on the server.
An inconsistent proposed ID must not abort saving the other grounded traits.
Preserve grounded descriptions that have no matching choice as free text.
Within a bounded, continuous appearance description in one paragraph, omitted
subjects may inherit the nearest unambiguous named character. Stop at another
subject, ordinary actions, uncertainty or an appearance change. Never repair a
fabricated quotation by inventing source text. Reconciliation compares the
manuscript with grounded first-pass evidence; rejected details are not complete.
If later passes cannot resolve a source-backed trait, retain it in the internal
unresolved diagnostics without weakening the evidence checks.
Map synonymous garment names such as 甲冑 and 鎧 to the armor choice, and retain
unsupported garment colors/materials with their garment in literal free text.
An explicit named profile heading and its immediately nested 容姿 property also
provide source ownership for appearance details. Keep the property's original
boundaries and literal evidence. A supported assertive classification note such
as 人型ではない存在 belongs to the heading, so it does not negate positive body
descriptions. Do not relax negation, uncertainty or state-change checks on the
appearance claim itself, or accept quotations crossing another profile/property.
An explicit different subject inside that property stops inherited ownership;
body-part descriptions alone do not switch the subject. State-scoped headings
must not turn a changed appearance into a base trait. Source-grounded changes
remain eligible for the separate state-change list.

An original screenplay speaker label such as `ハル「驚かないんだ」` is literal
evidence of that named speaker. Negation within their speech must not reject the
character's identity. Hypothetical or existence-negating narration and mentions
inside another character's dialogue remain insufficient. This exception applies
only to name admission; appearance ownership and negation checks stay strict.

Clients opt into appearance review with `?appearance_review=1`. The response
adds source-backed empty-field suggestions for existing human characters.
The released `unresolved` response field remains an empty array, so existing
Mobile clients stop displaying diagnostic quotations without an app update.
Web also ignores unresolved diagnostics retained in older responses or local state.
Keep internal coverage, grounding and persistence checks unchanged. Each accepted suggestion uses
`POST /api/entities/:id/appearance-review` with a known field, option value and
`expected_updated_at`. Recheck scope, the empty field and the entity revision
when saving. Preserve populated fields, historical custom values and siblings.
Replaying an already accepted value succeeds without another edit. Requests
without the query parameter retain the original autofill response contract.
Mobile uses its existing 55-second StoryAI write timeout for this action.
The staging CloudFront origin waits up to 60 seconds for the API response.

The normal character selection screen also shows a portrait grid beside the
name selector. A saved reference supplies the portrait. Characters without a
photo keep a selectable blank frame with the name underneath. Selecting a card
opens its editor. Its separate magnifier enlarges the photo without switching
characters. The list is scoped to the current work and organization.

Migration 053 adds the episode opt-in flag (default false). Migration 054
stores the directions separately from the manuscript (default empty list).
Deploy a compatible API and Worker first. For the expanded PostgreSQL 18
lineage apply each additive migration with its receipt, in order, after 052.
Refresh the runtime schema proof before enabling writes. Keep a compatible
image for rollback. The original episode API continues to read and edit
prose, including pre-existing Markdown headings. Its saves preserve the
directions. Version 2 of the episode list and update APIs also returns the
saved directions and opt-in flag. Turning directions off keeps them available
for later editing. Story improvement can return a separate editable list
when the client requests it with `include_production_notes`.

An opted-in episode accepts lines beginning with `#` or `＃` followed by a
supported direction with quoted source fragments. The space after the marker
is optional. Ordinary Markdown headings remain part of the manuscript.
Supported commands group two events in a panel, separate two events, or set a
registered character state or base-state return at a quoted event. The episode
planner separates these directions from prose and validates their placement
before applying the plan. Registered state references and the existing visual
fallback rules apply. A client requests enforcement on the whole-episode
autofill job with `production_notes_version: "v1"`. Missing, ambiguous or
conflicting anchors in this mode require review before applying the plan.
Released clients can continue using full-episode and single-page autofill
with the saved prose, including after they edit a quoted passage. Valid
AI-selected layout templates survive skeleton repair and
subsequent autofill when the template, frame and panel counts agree.

Opted-in manuscripts also accept paired `＃direction＃` at the relevant scene,
standalone `===` / `＝＝＝` page boundaries, and standalone `---` / `ーーー`
panel boundaries. These tokens stay at their original positions in the saved
manuscript; existing quoted notes remain in the sidecar list. Ordinary Markdown
headings (including closing `#`) and escaped delimiter lines remain prose.
Unclosed inline full-width instructions require correction before AI processing;
the released full-width `＃ heading` form remains ordinary prose.

Boundaries can be sparse. Only text bounded on both sides by authored markers
is fixed: either a panel marker and another panel/page marker fixes one panel,
or two page markers enclose one page. Unmarked leading/trailing prose remains
automatically divisible. Thus `=== A --- B ===` is one page with two panels,
while `prefix --- A --- suffix` fixes A alone. A fixed panel may contain several
actions or dialogue lines and must not be split. A fixed page has at most eight
panels; a fixed panel's source has at most 2,000 characters. Impossible bounds
fail explicitly without dropping source or overflowing to another page.

New clients opt skeleton and autofill jobs into this interpretation with
`production_notes_version: "v1"`. For versioned requests, authored inline commands
express intent even when the saved episode flag is off. The saved flag continues
to govern saved sidecar notes: inline commands must not reactivate disabled notes
or rewrite that flag. Old jobs and clients without the version marker retain their
previous path. Clients resolve the saved command intent after pending editor saves
and use the same intent for both skeleton and subsequent autofill, including cold
capability loads. Page estimation also honors explicit commands independently of
the saved flag.

Current Web and Mobile editors explain `===` page boundaries, `---` panel
boundaries and paired `#要望の内容#` instructions directly below the story input.
They do not offer a separate production-note enable/save checkbox. Removing that
UI must preserve the episode's saved sidecar flag and notes; it neither enables
disabled sidecars nor clears existing ones. Explicit inline commands continue
to use the capability-checked versioned path without a manual switch.

Generated layout metadata records the raw manuscript and each source block's
assigned panel slots. Detail, audit and final validation use the same ownership;
editing the source or losing the mapping requires rebuilding the structure.
An audit patch that violates output ownership or direction placement is rejected
as a whole under the existing optional-repair policy. The unchanged original
draft may be saved only after every context, manuscript and deterministic gate
passes again. Never insert source anchors merely to make a repaired draft pass;
invalid originals and stale source mappings remain hard failures.
Anchor selection excludes a closed leading `【登場人物の基本設定】` (or
`【登場人物の設定】`) through `【本文】` reference preamble when narrative follows
in the same source block; its raw text remains
available for character evidence and fingerprint checks. Require the narrative
anchor, not a profile heading, in the assigned scene. Unclosed preambles and
ordinary/in-story headings are not silently discarded.
A separately allocated profile-only block still requires correcting/rebuilding
the structure; do not silently remove its saved panel/page slots or invent an anchor.
Literal prose repeated outside an assigned slot is not by itself proof of a
split: continuing appearance can be described in multiple panels. A displaced
anchor or unique sentence that disappears from its assigned slots still fails;
explicit quoted dialogue remains exclusive unless authored in both blocks.
Event duplication and the timing/truth of repeated appearance remain the existing
semantic audit's responsibility; lexical checks do not classify every repeated
sentence as an event. Preserve the single audit and all other validation gates.
Pass deterministic manuscript violations to the existing single audit as source
data so it can repair an invalid detail draft without adding another audit pass.
Directions are editable composition notes, never dialogue, character base
attributes, or evidence for automatically created states. Wrapped existing
quoted state-timing commands use the established registered-state rules.
After command-aware skeleton allocation, GPT-6 Luna classifies paired directions
into page/panel frame-size and shape wishes against the final source-to-slot map.
Page-relative ordinals target the named panel, not the first panel carrying the
direction. Every direction is accounted for; camera shots and character changes
do not imply frame geometry. Preserve panel/page counts, order, text and ownership.
Size and aspect are independent (for example, a large horizontal third panel).
Later authored directions refine the same property in source order; an omitted
property retains the earlier instruction. This does not change anchor-conflict
validation for the existing quoted grouping/state commands.
Server-owned weighted RTL partitions produce normalized, nonoverlapping custom
frames; never accept model coordinates. Store these frames and manuscript mapping
with the skeleton in its existing transaction, using the existing custom layout
format without a new template ID. Subsequent autofill and image layout controls
preserve this geometry and its saved panel-size hints, identified by
`manuscript_frame_layout_version: 1`. Pages without frame wishes retain their selected template;
unversioned released-client jobs retain the prior skeleton behavior. Do not
retroactively change saved pages merely by reading them. Incompatible aesthetic
wishes use the best feasible partition without relaxing structural validation.
Character and automatic-state evidence excludes command tokens and cannot join
source fragments across an instruction. The raw manuscript remains the
concurrency/fingerprint authority.
For opted-in production-note processing, strict state extraction keeps a separate
snapshot of the original active source fields. Full-draft input cites only the
saved full draft, not sections re-derived after command removal; structured input
retains each saved section's identity. The compiler sees separate literal evidence
spans and uses the same source authority as final and transaction-locked validation.
Do not repair a field mismatch by remapping a quote or weakening evidence checks.

“話の長さから推定” counts nonempty authored page sections directly when standalone
`===` / `＝＝＝` boundaries are present, including the leading and trailing sections.
It returns that count as both `estimated_pages` and `explicit_page_count` without
calling the model. Empty edge sections do not add pages. For this manual estimate,
`panel_count` retains the known lower bound from authored blocks and
`calculated_pages` retains its ceiling divided by four for response compatibility;
clients show only the explicit page count, not an inferred panel total. More than
eight authored panel blocks within one such page is rejected. This estimate does
not change the sparse-boundary interpretation of generation or force unmarked
leading/trailing prose into fixed panels.
Without page boundaries, GPT-6 Luna / low estimates the current unsaved narrative
using validated block IDs and panel counts; the server computes
`ceil(total panels / 4)`. Count readable manga compositions, not individual verbs,
sentences or dialogue turns: short exchanges, related actions and accompanying
reactions may share one panel. Distinct times, locations and incompatible visual
states still need separate panels. Manual one-panel blocks count as one.
The API is authenticated,
organization-scoped and read-only: it does not save drafts or spend image credits.
Clients update the page-count field for review and normal saving, discard stale
results after scope/draft/count changes, and show an over-limit result without
clamping or overwriting the field. The existing new/increased-page limit applies.

AI story improvement preserves authored commands through a separate structured
writer: only identified prose fragments are editable. The server retains command
tokens and surrounding whitespace, validates the exact fragment ID set, then
reassembles and re-parses the boundary structure. Failure returns the original
draft for review instead of a version with lost or moved commands. No migration
or change to released response shapes is required.

### Image generation model rollout

Mobile 1.0.11 requires the compatible JavaScript update to display and accept
new paid image quotes after cutover. It discovers the preferred model,
displays the returned price and model, and recognizes verified 2.5 state
images. Stage this update against the released native dependency lock. Retain
the previous Web release's hashed JavaScript and CSS across the switch so
open tabs can finish lazy-loading the PDF exporter.

Before activation, stop new image admissions and drain image jobs accepted
under the previous policy. Then enable `OPENAI_IMAGE_SUNBURST_ENABLED` on
both API and Worker, retaining `OPENAI_IMAGE_MODEL=gpt-image-2` as the
pre-cutover configuration value. Active generation pins page generation,
regeneration, base references and state references to
`gpt-image-2.5-sunburst-2026-09-08`. A direct request from the released Web
uses the same pin. Mobile must explicitly request the advertised model.
An unaccepted GPT Image 2 quote requires a new quote before charging. A
replayed accepted request returns its existing receipt. Provider failure
follows the generation failure and credit recovery path. Record the actual
provider and snapshot on generated images. Imported-image analysis retains
its separate model and pricing. If the active snapshot becomes unavailable,
pause new image admissions until 2.5 is healthy. Preserve the original
model, ledger and receipt for historical jobs.
