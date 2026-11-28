import { googleAuthCapabilitiesV2Schema, googleLinkStartBodySchema, googleLinkStartSchema, googleLinkStatusSchema, type GoogleAuthCapabilities, type GoogleLinkStart, type GoogleLinkStatus } from './googleIdentityLink';
import type { CharacterAppearanceSuggestion, CharacterAutofillResult } from '../../../../packages/api-contract/src/characterAutofill.ts';
import type { EpisodeCharacterSuggestion } from '../../../../packages/api-contract/src/characterSuggestions.ts';
import { storyPageEstimateSchema, type StoryPageEstimate } from '../../../../packages/api-contract/src/storyPageEstimate.ts';
import {
  generationBatchAcceptRequestSchema,
  generationBatchCancelResponseSchema,
  generationBatchCapabilitiesSchema,
  generationBatchQuoteRequestSchema,
  generationBatchResumeRequestSchema,
  generationBatchSchema,
  generationBatchesSchema,
  type GenerationBatch,
  type GenerationBatchAcceptRequest,
  type GenerationBatchCapabilities,
  type GenerationBatchQuoteRequest,
  type GenerationBatchResumeRequest,
} from '../../../../packages/api-contract/src/generationBatch.ts';
import { normalizeGenerationJobRecord, type GenerationJobWireRecord } from '../domain/jobCompatibility';
import type { WorkCreationMetadata, WorkCreationMode } from './workCreation';
import { pageImageDeliveryPath, entityReferenceImageDeliveryPath, entityReferenceCandidateDeliveryPath, type ImageDeliveryMetadata } from '../domain/imageDelivery';
import type {
  BalloonRecord,
  BillingBalanceRecord,
  ChapterRecord,
  CompositionRecord,
  CurrentSessionRecord,
  EntityRecord,
  EntityReferenceSetRecord,
  EpisodeRecord,
  GenerationJobRecord,
  OrganizationAuditLogRecord,
  OrganizationBillingSummaryRecord,
  OrganizationBillingPlanRecord,
  OrganizationCreditBalanceRecord,
  OrganizationInvitationCreateRecord,
  OrganizationInvitationPreviewRecord,
  OrganizationInvitationRecord,
  OrganizationInvoiceRecord,
  OrganizationMemberRecord,
  OrganizationUsageEventRecord,
  OrganizationUsageSummaryRecord,
  OrganizationWorkspaceRecord,
  PageRecord,
  PageGenerationReadinessRecord,
  PanelFrameRecord,
  PanelRecord,
  SceneRecord,
  StoryEpisodeImprovementRecord,
  StoryCollaborationInput,
  WorkRecord,
} from '../types/api';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string | null;
  public readonly retryAfterMs: number | null;

  public constructor(
    message: string,
    status: number,
    code: string | null,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface PageGenerationWarmupGate {
  request(
    input: { eligible: boolean; pageId: string | null; organizationId?: string | null },
    warm: (pageId: string, organizationId?: string | null) => Promise<void>,
  ): Promise<void>;
}

export async function runBestEffortPageGenerationWarmup(
  warm: () => Promise<void>,
): Promise<void> {
  try {
    await warm();
  } catch {
    // Preparation must never block the actual generation path.
  }
}

export function createPageGenerationWarmupGate(): PageGenerationWarmupGate {
  const warmedKeys = new Set<string>();
  return {
    request: async (input, warm): Promise<void> => {
      const pageId = input.pageId;
      if (!input.eligible || pageId === null) return;
      const key = `${input.organizationId ?? 'personal'}:${pageId}`;
      if (warmedKeys.has(key)) return;
      warmedKeys.add(key);
      await runBestEffortPageGenerationWarmup(async () => warm(pageId, input.organizationId));
    },
  };
}

type JsonRequestInit = Omit<RequestInit, 'body'> & { body?: unknown; timeoutMs?: number };

const billingRedirectTimeoutMs = 30_000;

interface JsonErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

interface SseHandlers {
  onChunk: (text: string) => void;
  onDone?: () => void;
}

export interface BlobResponse {
  blob: Blob;
  contentType: string | null;
}

export interface CharacterSuggestionResponse {
  version: number;
  characters: EpisodeCharacterSuggestion[];
}

export interface EntityStateEditorRecord {
  id: string;
  entity_id: string;
  name: string | null;
  description: string | null;
  scene_id: string | null;
  costume_note: string | null;
  condition_note: string | null;
  hair_note: string | null;
  expression_default: string;
  extra_note: string | null;
  created_at: string;
  updated_at: string;
}

export class LyraApiClient {
  private readonly tokenProvider: () => string | null;
  private readonly baseUrl: string;

  public constructor(tokenProvider: () => string | null) {
    this.tokenProvider = tokenProvider;
    const configuredBaseUrl = import.meta.env.VITE_API_BASE_URL;
    this.baseUrl = typeof configuredBaseUrl === 'string' ? configuredBaseUrl : '';
  }

  public async getGoogleAuthCapabilities(): Promise<GoogleAuthCapabilities> {
    return googleAuthCapabilitiesV2Schema.parse(await this.request('/api/auth/capabilities?version=2'));
  }

  public async startGoogleIdentityLink(body: { platform: 'mobile' | 'web'; request_key: string }): Promise<GoogleLinkStart> {
    return googleLinkStartSchema.parse(await this.request('/api/auth/identity-links/google/start', { method: 'POST', body: googleLinkStartBodySchema.parse(body) }));
  }

  public async getGoogleIdentityLinkStatus(id: string): Promise<GoogleLinkStatus> {
    const parsedId = googleLinkStartSchema.shape.challenge_id.parse(id);
    return googleLinkStatusSchema.parse(await this.request(`/api/auth/identity-links/google/${parsedId}`));
  }

  public getOrganizationWorkspaces(): Promise<{ organizations: OrganizationWorkspaceRecord[] }> {
    return this.request('/api/organizations');
  }

  public getCurrentSession(): Promise<CurrentSessionRecord> {
    return this.request('/api/me');
  }

  public createOrganization(body: {
    name: string;
    legal_name?: string | null;
    billing_email?: string | null;
  }): Promise<OrganizationWorkspaceRecord> {
    return this.request('/api/organizations', { method: 'POST', body });
  }

  public getOrganization(organizationId: string): Promise<OrganizationWorkspaceRecord> {
    return this.request(`/api/organizations/${organizationId}`);
  }

  public updateOrganization(organizationId: string, body: Record<string, unknown>): Promise<{
    organization: OrganizationWorkspaceRecord['organization'];
  }> {
    return this.request(`/api/organizations/${organizationId}`, { method: 'PATCH', body });
  }

  public getOrganizationMembers(organizationId: string): Promise<{ members: OrganizationMemberRecord[] }> {
    return this.request(`/api/organizations/${organizationId}/members`);
  }

  public inviteOrganizationMember(
    organizationId: string,
    body: { email: string; role: OrganizationMemberRecord['role'] },
  ): Promise<OrganizationInvitationCreateRecord> {
    return this.request(`/api/organizations/${organizationId}/invitations`, { method: 'POST', body });
  }

  public getOrganizationInvitations(organizationId: string): Promise<{ invitations: OrganizationInvitationRecord[] }> {
    return this.request(`/api/organizations/${organizationId}/invitations`);
  }

  public resendOrganizationInvitation(
    organizationId: string,
    invitationId: string,
  ): Promise<OrganizationInvitationCreateRecord> {
    return this.request(`/api/organizations/${organizationId}/invitations/${invitationId}/resend`, {
      method: 'POST',
    });
  }

  public revokeOrganizationInvitation(
    organizationId: string,
    invitationId: string,
  ): Promise<{ invitation: OrganizationInvitationRecord }> {
    return this.request(`/api/organizations/${organizationId}/invitations/${invitationId}/revoke`, {
      method: 'POST',
    });
  }

  public updateOrganizationMember(
    organizationId: string,
    memberId: string,
    body: { role?: OrganizationMemberRecord['role']; status?: OrganizationMemberRecord['status'] },
  ): Promise<{ member: OrganizationMemberRecord }> {
    return this.request(`/api/organizations/${organizationId}/members/${memberId}`, { method: 'PATCH', body });
  }

  public removeOrganizationMember(organizationId: string, memberId: string): Promise<void> {
    return this.requestVoid(`/api/organizations/${organizationId}/members/${memberId}`, { method: 'DELETE' });
  }

  public acceptOrganizationInvitation(token: string): Promise<OrganizationWorkspaceRecord> {
    return this.request('/api/organization-invitations/accept', { method: 'POST', body: { token } });
  }

  public previewOrganizationInvitation(token: string): Promise<OrganizationInvitationPreviewRecord> {
    return this.request(`/api/organization-invitations/${encodeURIComponent(token)}`);
  }

  public getOrganizationBalance(organizationId: string): Promise<OrganizationCreditBalanceRecord> {
    return this.request(`/api/organizations/${organizationId}/credits/balance`);
  }

  public getOrganizationUsage(organizationId: string): Promise<{
    usage_events: OrganizationUsageEventRecord[];
    summary: OrganizationUsageSummaryRecord;
  }> {
    return this.request(`/api/organizations/${organizationId}/usage`);
  }

  public async downloadOrganizationUsageCsv(organizationId: string): Promise<BlobResponse> {
    const response = await fetch(
      this.toUrl(`/api/organizations/${organizationId}/usage.csv`),
      this.buildRequest({ method: 'GET' }),
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }

    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type'),
    };
  }

  public getOrganizationAuditLogs(organizationId: string): Promise<{ audit_logs: OrganizationAuditLogRecord[] }> {
    return this.request(`/api/organizations/${organizationId}/audit-logs`);
  }

  public getOrganizationBillingPlans(organizationId: string): Promise<{ subscription_plans: OrganizationBillingPlanRecord[] }> {
    return this.request(`/api/organizations/${organizationId}/billing/plans`);
  }

  public getOrganizationBilling(organizationId: string): Promise<OrganizationBillingSummaryRecord> {
    return this.request(`/api/organizations/${organizationId}/billing`);
  }

  public getOrganizationInvoices(organizationId: string): Promise<{ invoices: OrganizationInvoiceRecord[] }> {
    return this.request(`/api/organizations/${organizationId}/invoices`);
  }

  public createOrganizationSubscriptionCheckout(
    organizationId: string,
    planCode: 'enterprise_a' | 'enterprise_b' | 'enterprise_c',
  ): Promise<{ session_id: string; url: string }> {
    return this.request(`/api/organizations/${organizationId}/billing/checkout/subscription`, {
      method: 'POST',
      body: { plan_code: planCode },
      timeoutMs: billingRedirectTimeoutMs,
    });
  }

  public createOrganizationCreditCheckout(
    organizationId: string,
    packageCode: 'credits_200' | 'credits_1000' | 'credits_3000',
  ): Promise<{ session_id: string; package_code: string; url: string }> {
    return this.request(`/api/organizations/${organizationId}/billing/checkout/credits`, {
      method: 'POST',
      body: { package_code: packageCode },
      timeoutMs: billingRedirectTimeoutMs,
    });
  }

  public createOrganizationCustomerPortal(organizationId: string): Promise<{ url: string }> {
    return this.request(`/api/organizations/${organizationId}/billing/customer-portal`, {
      method: 'POST',
      timeoutMs: billingRedirectTimeoutMs,
    });
  }

  public getWorks(organizationId?: string | null): Promise<{ works: WorkRecord[] }> {
    return this.request(`/api/works${organizationQuery(organizationId)}`);
  }

  public bootstrapWork(
    body: { title: string; mode: WorkCreationMode; request_id: string },
    organizationId?: string | null,
  ): Promise<{ work: WorkRecord; chapter: ChapterRecord; episode: EpisodeRecord; mode: WorkCreationMode }> {
    return this.request(`/api/work-bootstraps${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public async getWorkCreationMetadata(workIds: readonly string[], organizationId?: string | null): Promise<{ metadata: WorkCreationMetadata[] }> {
    const metadata: WorkCreationMetadata[] = [];
    const maxIdsPerRequest = 100;
    for (let index = 0; index < workIds.length; index += maxIdsPerRequest) {
      const query = new URLSearchParams({ work_ids: workIds.slice(index, index + maxIdsPerRequest).join(',') });
      if (organizationId) query.set('organization_id', organizationId);
      const response = await this.request<{ metadata: WorkCreationMetadata[] }>(`/api/work-creation-metadata?${query.toString()}`);
      metadata.push(...(response.metadata ?? []));
    }
    return { metadata };
  }

  public createWork(body: Record<string, unknown>, organizationId?: string | null): Promise<WorkRecord> {
    return this.request('/api/works', {
      method: 'POST',
      body: organizationId === undefined || organizationId === null || organizationId.trim().length === 0
        ? body
        : { ...body, organization_id: organizationId },
    });
  }

  public updateWork(workId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<WorkRecord> {
    return this.request(`/api/works/${workId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public getChapters(workId: string, organizationId?: string | null): Promise<{ chapters: ChapterRecord[] }> {
    return this.request(`/api/works/${workId}/chapters${organizationQuery(organizationId)}`);
  }

  public createChapter(workId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<ChapterRecord> {
    return this.request(`/api/works/${workId}/chapters${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public updateChapter(chapterId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<ChapterRecord> {
    return this.request(`/api/chapters/${chapterId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public moveChapter(chapterId: string, direction: 'up' | 'down', organizationId?: string | null): Promise<ChapterRecord> {
    return this.request(`/api/chapters/${chapterId}/move${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: { direction },
    });
  }

  public deleteChapter(chapterId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/chapters/${chapterId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public getEpisodes(chapterId: string, organizationId?: string | null, version2 = false): Promise<{ episodes: EpisodeRecord[] }> {
    return this.request(`/api/chapters/${chapterId}/episodes${episodeContractQuery(organizationId, version2)}`);
  }

  public createEpisode(chapterId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<EpisodeRecord> {
    return this.request(`/api/chapters/${chapterId}/episodes${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public updateEpisode(episodeId: string, body: Record<string, unknown>, organizationId?: string | null, version2 = false): Promise<EpisodeRecord> {
    return this.request(`/api/episodes/${episodeId}${episodeContractQuery(organizationId, version2)}`, { method: 'PUT', body });
  }

  public moveEpisode(
    episodeId: string,
    direction: 'up' | 'down',
    organizationId?: string | null,
    crossChapter = false,
  ): Promise<EpisodeRecord> {
    return this.request(`/api/episodes/${episodeId}/move${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: crossChapter ? { direction, cross_chapter: true } : { direction },
    });
  }

  public deleteEpisode(episodeId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/episodes/${episodeId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public generatePageSkeleton(
    episodeId: string,
    body?: {
      overwrite_existing?: boolean;
      preserve_generated_images?: boolean;
      apply_story_plan?: boolean;
      production_notes_version?: 'v1';
      language?: 'ja' | 'en';
    },
    organizationId?: string | null,
  ): Promise<
    | {
        job_id: string;
        queued: true;
        story_plan_applied: boolean;
      }
    | {
        pages_created: number;
        panels_created: number;
        replaced_existing: boolean;
        story_plan_applied: boolean;
        story_plan_job_id: string | null;
        story_plan_result?: {
          updated_page_count: number;
          updated_panel_count: number;
          updated_assignment_count: number;
          filled_field_count: number;
          compiler_used: boolean;
          compiler_provider: 'openai' | 'fallback';
          compiler_model: string | null;
          compiler_prompt_version: string | null;
          compiler_error: string | null;
        } | null;
      }
  > {
    return this.request(`/api/episodes/${episodeId}/generate-page-skeleton${organizationQuery(organizationId)}`, {
      method: 'POST',
      ...(body === undefined ? {} : { body }),
    });
  }

  public getPageSkeletonCapabilities(
    organizationId?: string | null,
  ): Promise<{ preserve_generated_images: boolean }> {
    return this.request(`/api/story/page-skeleton-capabilities${organizationQuery(organizationId)}`);
  }

  public streamStoryCollaboration(
    input: StoryCollaborationInput,
    handlers: SseHandlers,
    organizationId?: string | null,
  ): Promise<void> {
    return this.stream(`/api/story/collaborate${organizationQuery(organizationId)}`, input, handlers);
  }

  public improveEpisodeDraft(body: {
    include_production_notes?: true;
    episode_id: string;
    instruction: string;
    language: 'ja' | 'en';
    base_draft: {
      title: string | null;
      purpose: string | null;
      story_input_mode: 'structured' | 'full';
      story_full_draft: string | null;
      introduction: string | null;
      middle: string | null;
      climax: string | null;
      ending_hook: string | null;
    };
  }, organizationId?: string | null): Promise<StoryEpisodeImprovementRecord> {
    return this.request(`/api/story/improve-episode-draft${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public async estimateStoryPages(body: {
    episode_id: string;
    production_notes_enabled: boolean;
    language: 'ja' | 'en';
    base_draft: {
      title?: string | null;
      purpose?: string | null;
      story_input_mode: 'structured' | 'full';
      story_full_draft: string | null;
      introduction: string | null;
      middle: string | null;
      climax: string | null;
      ending_hook: string | null;
    };
  }, organizationId?: string | null): Promise<StoryPageEstimate> {
    return storyPageEstimateSchema.parse(await this.request(
      `/api/story/estimate-pages${organizationQuery(organizationId)}`,
      { method: 'POST', body },
    ));
  }

  public getCharacterSuggestionCapabilities(): Promise<{ enabled: boolean }> {
    return this.request('/api/story/character-suggestion-capabilities');
  }

  public getCharacterAutofillCapabilities(): Promise<{ enabled: boolean }> {
    return this.request('/api/story/character-autofill-capabilities');
  }

  public getStoryProductionNoteCapabilities(): Promise<{ enabled: boolean }> {
    return this.request('/api/story/production-notes-capabilities');
  }

  public getEpisodeCharacterSuggestions(
    episodeId: string,
    body: { version: number; production_notes_enabled?: boolean },
    organizationId?: string | null,
  ): Promise<CharacterSuggestionResponse> {
    return this.request(`/api/episodes/${episodeId}/character-suggestions${organizationQuery(organizationId)}`, {
      method: 'POST',
      body,
    });
  }

  public autofillEpisodeCharacters(
    episodeId: string,
    body: { version: number },
    organizationId?: string | null,
  ): Promise<CharacterAutofillResult> {
    const params = new URLSearchParams(organizationQuery(organizationId));
    params.set('appearance_review', '1');
    return this.request(`/api/episodes/${episodeId}/character-autofill?${params.toString()}`, {
      method: 'POST',
      body,
    });
  }

  public approveCharacterAppearance(
    suggestion: Pick<CharacterAppearanceSuggestion, 'entity_id' | 'field' | 'value' | 'expected_updated_at'>,
    organizationId?: string | null,
  ): Promise<EntityRecord> {
    const { entity_id: entityId, field, value, expected_updated_at } = suggestion;
    return this.request(`/api/entities/${entityId}/appearance-review${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: { field, value, expected_updated_at },
    });
  }

  public getEntity(entityId: string, organizationId?: string | null): Promise<EntityRecord> {
    return this.request(`/api/entities/${entityId}${organizationQuery(organizationId)}`);
  }

  public getEntities(workId: string, organizationId?: string | null): Promise<{ entities: EntityRecord[] }> {
    return this.request(`/api/works/${workId}/entities${organizationQuery(organizationId)}`);
  }

  public createEntity(workId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<EntityRecord> {
    return this.request(`/api/works/${workId}/entities${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public updateEntity(entityId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<EntityRecord> {
    return this.request(`/api/entities/${entityId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public deleteEntity(entityId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/entities/${entityId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public importEntityImage(body: Record<string, unknown>, organizationId?: string | null): Promise<{
    suggested_fields: Record<string, unknown>;
    prompt_supplement: string;
    tmp_image_token: string;
  }> {
    return this.request(`/api/entities/import-image${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public bindEntityReferenceCandidate(entityId: string, candidateToken: string, organizationId?: string | null): Promise<{candidate_token: string}> {
    return this.request('/api/entities/' + entityId + '/reference-candidate/bind' + organizationQuery(organizationId), {
      method: 'POST', body: {candidate_token: candidateToken},
    });
  }

  public generateEntityReference(entityId: string, body?: Record<string, unknown>, organizationId?: string | null): Promise<{ job_id: string }> {
    return this.request(`/api/entities/${entityId}/generate-reference${organizationQuery(organizationId)}`, {
      method: 'POST',
      ...(body === undefined ? {} : { body }),
    });
  }

  public async generatePreferredEntityReference(
    entityId: string,
    sourceCandidateToken: string | undefined,
    organizationId?: string | null,
  ): Promise<{ job_id: string }> {
    const quoted = await this.generateSunburstIfAvailable('entity_preview', entityId, organizationId,
      sourceCandidateToken === undefined ? {} : { source_candidate_token: sourceCandidateToken });
    return quoted ?? this.generateEntityReference(
      entityId, sourceCandidateToken === undefined ? undefined : { source_candidate_token: sourceCandidateToken }, organizationId,
    );
  }

  public getEntityReferenceSet(entityId: string, organizationId?: string | null): Promise<EntityReferenceSetRecord> {
    return this.request(`/api/entities/${entityId}/reference-set${organizationQuery(organizationId)}`);
  }

  public confirmEntityReference(
    entityId: string,
    body: Record<string, unknown>,
    organizationId?: string | null,
  ): Promise<EntityReferenceSetRecord> {
    return this.request(`/api/entities/${entityId}/reference/confirm${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public deleteEntityReference(entityId: string, refId: string, organizationId?: string | null): Promise<EntityReferenceSetRecord> {
    return this.request(`/api/entities/${entityId}/reference/${refId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public getEntityStates(entityId: string, organizationId?: string | null): Promise<{ entity_states: EntityStateEditorRecord[] }> {
    return this.request(`/api/entities/${entityId}/states${organizationQuery(organizationId)}`);
  }

  public generateEntityStateReference(
    entityId: string,
    stateId: string,
    organizationId?: string | null,
  ): Promise<{ job_id: string; state_revision: string }> {
    return this.request(
      `/api/entities/${entityId}/states/${stateId}/generate-reference${organizationQuery(organizationId)}`,
      { method: 'POST' },
    );
  }

  public async exportEntityStateReferenceImage(entityId: string, stateId: string): Promise<BlobResponse> {
    const response = await fetch(this.toUrl(`/api/web/entities/${entityId}/states/${stateId}/reference-image`), this.buildRequest({ method: 'GET' }));
    if (!response.ok) throw await this.toApiError(response);
    return { blob: await response.blob(), contentType: response.headers.get('Content-Type') };
  }

  public confirmEntityStateReference(
    entityId: string,
    stateId: string,
    body: { candidate_token: string; expected_state_revision: string },
    organizationId?: string | null,
  ): Promise<{ entity_id: string; state_id: string; state_revision: string }> {
    return this.request(
      `/api/entities/${entityId}/states/${stateId}/reference/confirm${organizationQuery(organizationId)}`,
      { method: 'POST', body },
    );
  }

  public saveNamedEntityState(
    entityId: string,
    stateId: string | null,
    body: { name: string; description: string },
    organizationId?: string | null,
  ): Promise<EntityStateEditorRecord> {
    return this.request(
      `/api/entities/${entityId}/states${stateId === null ? '' : `/${stateId}`}${organizationQuery(organizationId)}`,
      { method: stateId === null ? 'POST' : 'PUT', body },
    );
  }

  public getScenes(episodeId: string, organizationId?: string | null): Promise<{ scenes: SceneRecord[] }> {
    return this.request(`/api/episodes/${episodeId}/scenes${organizationQuery(organizationId)}`);
  }

  public createScene(episodeId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<SceneRecord> {
    return this.request(`/api/episodes/${episodeId}/scenes${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public updateScene(sceneId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<SceneRecord> {
    return this.request(`/api/scenes/${sceneId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public getPages(episodeId: string, organizationId?: string | null): Promise<{ pages: PageRecord[] }> {
    return this.request(`/api/episodes/${episodeId}/pages${organizationQuery(organizationId)}`);
  }

  public getPage(pageId: string, organizationId?: string | null): Promise<PageRecord> {
    return this.request(`/api/pages/${pageId}${organizationQuery(organizationId)}`);
  }

  public async getGenerationBatchCapabilities(organizationId?: string | null): Promise<GenerationBatchCapabilities | null> {
    try {
      const response = await this.request<unknown>(`/api/generation-batch-capabilities${organizationQuery(organizationId)}`);
      return generationBatchCapabilitiesSchema.parse(response);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  public async createGenerationBatchQuote(input: GenerationBatchQuoteRequest, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request<unknown>(`/api/generation-batch-quotes${organizationQuery(organizationId)}`, {
      method: 'POST', body: generationBatchQuoteRequestSchema.parse(input),
    });
    return generationBatchSchema.parse(response);
  }

  public async acceptGenerationBatch(batchId: string, input: GenerationBatchAcceptRequest, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request<unknown>(`/api/generation-batches/${encodeURIComponent(batchId)}/accept${organizationQuery(organizationId)}`, {
      method: 'POST', body: generationBatchAcceptRequestSchema.parse(input),
    });
    return generationBatchSchema.parse(response);
  }

  public async listGenerationBatches(workId: string, episodeId?: string | null, organizationId?: string | null): Promise<GenerationBatch[]> {
    const response = await this.request<unknown>(`/api/generation-batches${generationBatchListQuery(workId, episodeId, organizationId)}`);
    return generationBatchesSchema.parse(response).batches;
  }

  public async getGenerationBatch(batchId: string, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request<unknown>(`/api/generation-batches/${encodeURIComponent(batchId)}${organizationQuery(organizationId)}`);
    return generationBatchSchema.parse(response);
  }

  public async cancelGenerationBatch(batchId: string, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request<unknown>(`/api/generation-batches/${encodeURIComponent(batchId)}/cancel${organizationQuery(organizationId)}`, { method: 'POST' });
    return generationBatchCancelResponseSchema.parse(response).batch;
  }

  public async resumeGenerationBatch(batchId: string, input: GenerationBatchResumeRequest, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request<unknown>(`/api/generation-batches/${encodeURIComponent(batchId)}/resume${organizationQuery(organizationId)}`, {
      method: 'POST', body: generationBatchResumeRequestSchema.parse(input),
    });
    return generationBatchSchema.parse(response);
  }

  public updatePage(pageId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<PageRecord> {
    return this.request(`/api/pages/${pageId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public autofillPageFromScenes(pageId: string, language: 'ja' | 'en', organizationId?: string | null): Promise<{
    updated_panel_count: number;
    filled_field_count: number;
    compiler_used: boolean;
    compiler_provider: 'openai' | 'fallback';
    compiler_model: string | null;
    compiler_prompt_version: string | null;
    compiler_error: string | null;
  }> {
    return this.request(`/api/pages/${pageId}/autofill-from-scenes${organizationQuery(organizationId)}`, { method: 'POST', body: { language } });
  }

  public autofillEpisodePagesFromStory(
    episodeId: string,
    language: 'ja' | 'en',
    organizationId?: string | null,
    applyProductionNotes = false,
  ): Promise<{
    job_id: string;
  }> {
    return this.request(`/api/episodes/${episodeId}/autofill-pages-from-story${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: { language, ...(applyProductionNotes ? { production_notes_version: 'v1' } : {}) },
    });
  }

  public getPageGenerationReadiness(pageId: string, organizationId?: string | null): Promise<PageGenerationReadinessRecord> {
    return this.request(`/api/pages/${pageId}/generation-readiness${organizationQuery(organizationId)}`);
  }

  public async warmPageGeneration(pageId: string, organizationId?: string | null): Promise<void> {
    try {
      await this.requestVoid(
        `/api/pages/${pageId}/generation-warmup${organizationQuery(organizationId)}`,
        { method: 'POST' },
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return;
      throw error;
    }
  }

  public generatePage(
    pageId: string,
    organizationId?: string | null,
    renderStyle?: 'monochrome',
  ): Promise<{ job_id: string }> {
    return this.request(`/api/pages/${pageId}/generate${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: renderStyle === 'monochrome' ? { render_style: 'monochrome' } : undefined,
    });
  }

  public async generatePreferredPage(
    pageId: string,
    regenerate: boolean,
    organizationId?: string | null,
    renderStyle?: 'monochrome',
  ): Promise<{ job_id: string }> {
    const quoted = await this.generateSunburstIfAvailable(
      regenerate ? 'page_regenerate' : 'page_generate', pageId, organizationId, { render_style: renderStyle ?? 'color' },
    );
    return quoted ?? this.generatePage(pageId, organizationId, renderStyle);
  }

  private async generateSunburstIfAvailable(
    operation: 'page_generate' | 'page_regenerate' | 'entity_preview',
    targetId: string,
    organizationId: string | null | undefined,
    options: { source_candidate_token?: string; render_style?: 'color' | 'monochrome' },
  ): Promise<{ job_id: string } | null> {
    const scope = organizationQuery(organizationId);
    let capability: { image_model: string };
    try {
      capability = await this.request(`/api/generation-quote-capabilities${scope}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
    if (capability.image_model !== 'gpt-image-2.5-sunburst') return null;

    const quote = await this.request<{
      quote_id: string; quote_token: string; operation: string; target_id: string; image_model: string;
      billing_scope: { organization_id: string | null };
    }>(`/api/generation-quotes${scope}`, {
      method: 'POST',
      body: { operation, target_id: targetId, image_model: capability.image_model, ...options },
    });
    if (quote.image_model !== capability.image_model || quote.operation !== operation || quote.target_id !== targetId ||
      quote.billing_scope.organization_id !== (organizationId ?? null)) {
      throw new ApiError('The image quote changed before generation.', 409, 'QUOTE_CHANGED');
    }
    const receipt = await this.request<{ job_id: string | null }>(
      `/api/generation-quotes/${encodeURIComponent(quote.quote_id)}/accept${scope}`,
      { method: 'POST', body: { quote_token: quote.quote_token, request_key: crypto.randomUUID() } },
    );
    if (receipt.job_id === null) throw new ApiError('The image generation was not queued.', 409, 'QUOTE_NOT_ACCEPTED');
    return { job_id: receipt.job_id };
  }

  public confirmPage(pageId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/pages/${pageId}/confirm${organizationQuery(organizationId)}`, { method: 'POST' });
  }

  public reopenPage(pageId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/pages/${pageId}/reopen${organizationQuery(organizationId)}`, { method: 'POST' });
  }

  public getPanels(pageId: string, organizationId?: string | null): Promise<{ panels: PanelRecord[] }> {
    return this.request(`/api/pages/${pageId}/panels${organizationQuery(organizationId)}`);
  }

  public updatePanelStructure(pageId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<{ panel_ids: string[]; created_panel_id: string | null; frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/panel-structure${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public createPanel(pageId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<PanelRecord> {
    return this.request(`/api/pages/${pageId}/panels${organizationQuery(organizationId)}`, { method: 'POST', body });
  }

  public updatePanel(panelId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<PanelRecord> {
    return this.request(`/api/panels/${panelId}${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public deletePanel(panelId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/panels/${panelId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public reorderPanels(pageId: string, panelIds: string[], organizationId?: string | null): Promise<{ panels: PanelRecord[] }> {
    return this.request(`/api/pages/${pageId}/panels/order${organizationQuery(organizationId)}`, {
      method: 'PUT',
      body: { panel_ids: panelIds },
    });
  }

  public replacePanelAssignments(panelId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<{
    entities: PanelRecord['entities'];
  }> {
    return this.request(`/api/panels/${panelId}/entities${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public getFrames(pageId: string, organizationId?: string | null): Promise<{ frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/frames${organizationQuery(organizationId)}`);
  }

  public applyFrameTemplate(pageId: string, templateId: string, organizationId?: string | null): Promise<{
    template_id: string;
    panel_count: number;
    frames: PanelFrameRecord[];
  }> {
    return this.request(`/api/pages/${pageId}/frames/apply-template${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: { template_id: templateId },
    });
  }

  public applyPageLayoutTemplate(pageId: string, templateId: string, allowPanelTruncation: boolean, organizationId?: string | null): Promise<{
    template_id: string;
    panel_count: number;
    created_panel_count: number;
    deleted_panel_count: number;
    frames: PanelFrameRecord[];
  }> {
    return this.request(`/api/pages/${pageId}/layout-template${organizationQuery(organizationId)}`, {
      method: 'POST',
      body: {
        template_id: templateId,
        allow_panel_truncation: allowPanelTruncation,
      },
    });
  }

  public replaceFrames(pageId: string, body: Record<string, unknown>, organizationId?: string | null): Promise<{ frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/frames${organizationQuery(organizationId)}`, { method: 'PUT', body });
  }

  public getBalloons(pageId: string): Promise<{ balloons: BalloonRecord[] }> {
    return this.request(`/api/pages/${pageId}/balloons`);
  }

  public createBalloon(pageId: string, body: Record<string, unknown>): Promise<BalloonRecord> {
    return this.request(`/api/pages/${pageId}/balloons`, { method: 'POST', body });
  }

  public updateBalloon(balloonId: string, body: Record<string, unknown>): Promise<BalloonRecord> {
    return this.request(`/api/balloons/${balloonId}`, { method: 'PUT', body });
  }

  public deleteBalloon(balloonId: string): Promise<void> {
    return this.requestVoid(`/api/balloons/${balloonId}`, { method: 'DELETE' });
  }

  public autoBalloons(pageId: string): Promise<{ balloons: BalloonRecord[] }> {
    return this.request(`/api/pages/${pageId}/auto-balloons`, { method: 'POST' });
  }

  public getCompositions(searchParams = new URLSearchParams()): Promise<{ compositions: CompositionRecord[] }> {
    const query = searchParams.toString();
    return this.request(`/api/compositions${query.length > 0 ? `?${query}` : ''}`);
  }

  public async getJob(jobId: string, organizationId?: string | null): Promise<GenerationJobRecord> {
    return normalizeGenerationJobRecord(await this.request<GenerationJobWireRecord>(`/api/jobs/${jobId}${jobContractQuery(organizationId)}`));
  }

  public async cancelJob(jobId: string, organizationId?: string | null): Promise<GenerationJobRecord> {
    return normalizeGenerationJobRecord(await this.request<GenerationJobWireRecord>(`/api/jobs/${jobId}/cancel${jobContractQuery(organizationId)}`, {
      method: 'POST',
    }));
  }

  public getBalance(): Promise<BillingBalanceRecord> {
    return this.request('/api/billing/balance');
  }

  public createSubscriptionCheckout(planCode: 'standard' | 'premium'): Promise<{ session_id: string; url: string }> {
    return this.request('/api/billing/checkout/subscription', {
      method: 'POST',
      body: { plan_code: planCode },
      timeoutMs: billingRedirectTimeoutMs,
    });
  }

  public createCreditCheckout(
    packageCode: 'credits_200' | 'credits_1000' | 'credits_3000',
  ): Promise<{ session_id: string; package_code: string; url: string }> {
    return this.request('/api/billing/checkout/credits', {
      method: 'POST',
      body: { package_code: packageCode },
      timeoutMs: billingRedirectTimeoutMs,
    });
  }

  public createCustomerPortal(): Promise<{ url: string }> {
    return this.request('/api/billing/customer-portal', { method: 'POST', timeoutMs: billingRedirectTimeoutMs });
  }

  public async exportPageImage(pageId: string, organizationId?: string | null, image?: ImageDeliveryMetadata | null, webDeliveryEnabled = false): Promise<BlobResponse> {
    const response = await fetch(
      this.toUrl(`${pageImageDeliveryPath(pageId, image, webDeliveryEnabled)}${organizationQuery(organizationId)}`),
      this.buildRequest({ method: 'GET' }),
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }

    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type'),
    };
  }

  public async exportEntityReferenceImage(
    entityId: string,
    refId: string,
    organizationId?: string | null,
    image?: ImageDeliveryMetadata | null,
    webDeliveryEnabled?: boolean,
  ): Promise<BlobResponse> {
    const response = await fetch(
      this.toUrl(`${entityReferenceImageDeliveryPath(entityId, refId, image, webDeliveryEnabled)}${organizationQuery(organizationId)}`),
      this.buildRequest({ method: 'GET' }),
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }

    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type'),
    };
  }

  public async exportEntityReferenceCandidateImage(
    entityId: string,
    candidateToken: string,
    organizationId?: string | null,
    image?: ImageDeliveryMetadata | null,
    webDeliveryEnabled?: boolean,
  ): Promise<BlobResponse> {
    const params = new URLSearchParams({ candidate_token: candidateToken });
    if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
      params.set('organization_id', organizationId);
    }
    const response = await fetch(
      this.toUrl(`${entityReferenceCandidateDeliveryPath(entityId, image, webDeliveryEnabled)}?${params.toString()}`),
      this.buildRequest({ method: 'GET' }),
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }

    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type'),
    };
  }

  private async request<T>(path: string, init: JsonRequestInit = {}): Promise<T> {
    const response = await this.fetchWithOptionalTimeout(path, init);
    if (!response.ok) {
      throw await this.toApiError(response);
    }

    return (await response.json()) as T;
  }

  private async requestVoid(path: string, init: JsonRequestInit = {}): Promise<void> {
    const response = await this.fetchWithOptionalTimeout(path, init);
    if (!response.ok) {
      throw await this.toApiError(response);
    }
  }

  private async fetchWithOptionalTimeout(path: string, init: JsonRequestInit): Promise<Response> {
    if (init.timeoutMs === undefined) {
      return await fetch(this.toUrl(path), this.buildRequest(init));
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), init.timeoutMs);
    try {
      return await fetch(this.toUrl(path), this.buildRequest({ ...init, signal: controller.signal }));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new ApiError('The billing page took too long to prepare. Please try again.', 504, 'BILLING_TIMEOUT');
      }
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  private async stream(path: string, body: unknown, handlers: SseHandlers): Promise<void> {
    const response = await fetch(this.toUrl(path), this.buildRequest({ method: 'POST', body }));
    if (!response.ok) {
      throw await this.toApiError(response);
    }
    if (response.body === null) {
      throw new ApiError('Story collaboration stream is unavailable', 500, 'STREAM_UNAVAILABLE');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = 'message';
    let dataLines: string[] = [];

    const flushEvent = (): void => {
      if (dataLines.length === 0) {
        currentEvent = 'message';
        return;
      }

      const data = dataLines.join('\n');
      if (currentEvent === 'chunk') {
        const parsed = JSON.parse(data) as { text?: string };
        if (typeof parsed.text === 'string') {
          handlers.onChunk(parsed.text);
        }
      } else if (currentEvent === 'done') {
        handlers.onDone?.();
      } else if (currentEvent === 'error') {
        const parsed = JSON.parse(data) as { message?: string };
        throw new ApiError(parsed.message ?? 'Story collaboration failed', 500, 'SSE_ERROR');
      }

      currentEvent = 'message';
      dataLines = [];
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim().length > 0) {
          flushEvent();
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, '\n');

      let boundaryIndex = buffer.indexOf('\n\n');
      while (boundaryIndex >= 0) {
        const message = buffer.slice(0, boundaryIndex);
        buffer = buffer.slice(boundaryIndex + 2);

        for (const line of message.split('\n')) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
            continue;
          }
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }

        flushEvent();
        boundaryIndex = buffer.indexOf('\n\n');
      }
    }
  }

  private buildRequest(init: JsonRequestInit): RequestInit {
    const token = this.tokenProvider();
    const headers = new Headers(init.headers);
    headers.set('X-Lyra-Credit-Recovery', '1');

    if (token !== null) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }

    return {
      ...init,
      headers,
      body: init.body === undefined ? init.body : JSON.stringify(init.body),
    };
  }

  private toUrl(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async toApiError(response: Response): Promise<ApiError> {
    const fallbackMessage = `${response.status} ${response.statusText}`;
    const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'));

    try {
      const json = (await response.json()) as JsonErrorBody;
      const message = json.error?.message ?? fallbackMessage;
      const code = json.error?.code ?? null;
      return new ApiError(message, response.status, code, retryAfterMs);
    } catch {
      return new ApiError(fallbackMessage, response.status, null, retryAfterMs);
    }
  }
}

function parseRetryAfterMs(value: string | null): number | null {
  if (value === null || value.trim().length === 0) {
    return null;
  }

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 60_000);
  }

  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) {
    return null;
  }

  return Math.min(Math.max(retryAt - Date.now(), 0), 60_000);
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2) {
    return null;
  }

  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = atob(padded);
    const payload = JSON.parse(decoded) as unknown;

    return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function jobContractQuery(organizationId: string | null | undefined): string {
  const params = new URLSearchParams(organizationQuery(organizationId));
  params.set('job_contract', 'v2');
  return `?${params.toString()}`;
}

function organizationQuery(organizationId: string | null | undefined): string {
  if (organizationId === undefined || organizationId === null || organizationId.trim().length === 0) {
    return '';
  }

  return `?organization_id=${encodeURIComponent(organizationId)}`;
}

function generationBatchListQuery(
  workId: string,
  episodeId: string | null | undefined,
  organizationId: string | null | undefined,
): string {
  const params = new URLSearchParams({ work_id: workId });
  if (episodeId !== undefined && episodeId !== null) params.set('episode_id', episodeId);
  if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
    params.set('organization_id', organizationId);
  }
  return `?${params.toString()}`;
}

function episodeContractQuery(organizationId: string | null | undefined, version2: boolean): string {
  const params = new URLSearchParams();
  if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
    params.set('organization_id', organizationId);
  }
  if (version2) params.set('version', '2');
  const query = params.toString();
  return query.length === 0 ? '' : `?${query}`;
}
