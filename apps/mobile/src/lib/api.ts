import { workDeletionSchema, workDeletionsSchema, type WorkDeletionRecord, type WorkDeletionsRecord } from '@/domain/workDeletion';
import { pageSkeletonCapabilitiesSchema, type PageSkeletonCapabilities } from '@/domain/pageSkeletonCapabilities';
import {
  characterSuggestionsSchema,
  type EpisodeCharacterSuggestion,
} from '@/domain/characterSuggestionsContract';
import {
  characterAutofillWithReviewResultSchema,
  type CharacterAppearanceSuggestion,
  type CharacterAutofillResult,
} from '@/domain/characterAutofillContract';

import type { GenerationQuote, GenerationQuoteReceipt, GenerationQuoteAcceptance, GenerationQuoteRequest } from '@/domain/pageGenerationQuote';
import { googleAuthCapabilitiesSchema, googleLinkStartBodySchema, googleLinkStartSchema, googleLinkStatusSchema, type GoogleAuthCapabilities, type GoogleLinkStart, type GoogleLinkStartBody, type GoogleLinkStatus } from '@/domain/googleAuth';
import { z, type ZodType } from 'zod';
import {
  bootstrapWorkBodySchema, workBootstrapResultSchema, workCreationMetadataResponseSchema,
  type WorkBootstrapPayload, type WorkBootstrapResult, type WorkCreationMetadata,
} from '@/domain/workCreation';
import type { EditableEntityState, NamedEntityStatePayload } from '@/domain/entityStateEditor';
import type { InsertPanelAfterPayload, PanelStructurePayload, PanelStructureResult } from '@/domain/panelInsertion';
import type { EpisodeStateAutofillRequestOptions } from '@/domain/episodeStateAutofillPolicy';
import { onlineManager } from '@tanstack/react-query';
import { storyPageEstimateSchema, type StoryPageEstimate } from '@/domain/storyPageEstimateContract';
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
} from '@/domain/generationBatchContract';

import {
  generationQuoteRequestSchema, generationQuoteAcceptanceSchema, generationQuoteResponseSchema, generationQuoteReceiptSchema,
  accountDeletionPreviewSchema,
  accountDeletionResultSchema,
  apiErrorBodySchema,
  balloonSchema,
  balloonsResponseSchema,
  billingBalanceSchema,
  chapterSchema,
  chaptersResponseSchema,
  compositionsResponseSchema,
  currentSessionSchema,
  createEpisodeExportResponseSchema,
  entitiesResponseSchema,
  entityStateSchema,
  entityStateReferenceGenerationResponseSchema,
  entityStateReferenceResponseSchema,
  confirmEntityStateReferenceBodySchema,
  entityStatesResponseSchema,
  entityImportResponseSchema,
  entityReferenceUploadPresignResponseSchema,
  entityReferenceGenerationAvailabilitySchema,
  entityReferenceSetSchema,
  entitySchema,
  episodeSchema,
  episodeV2Schema,
  episodesResponseSchema,
  episodesV2ResponseSchema,
  episodeExportStatusResponseSchema,
  frameTemplateResponseSchema,
  framesResponseSchema,
  generationJobSchema,
  generationJobsResponseSchema,
  jobAcceptedSchema,
  layoutTemplateResponseSchema,
  mobilePurchaseAccountBindingSchema,
  mobileStoreProductCatalogSchema,
  mobileStorePurchaseResultSchema,
  mobileStoreRestoreResultSchema,
  organizationAuditLogsResponseSchema,
  organizationBillingSummarySchema,
  organizationCreditBalanceSchema,
  organizationCreditCheckoutSchema,
  organizationCustomerPortalSchema,
  organizationInvitationPreviewSchema,
  organizationInvitationActionResponseSchema,
  organizationInvitationsResponseSchema,
  organizationInvitationUpdateResponseSchema,
  organizationInvoicesResponseSchema,
  organizationMembersResponseSchema,
  organizationMemberUpdateResponseSchema,
  organizationPlansResponseSchema,
  organizationSubscriptionCheckoutSchema,
  organizationUsageResponseSchema,
  organizationUpdateResponseSchema,
  organizationWorkspaceDetailSchema,
  organizationWorkspaceSchema,
  pageAutofillResponseSchema,
  pageGenerationReadinessSchema,
  pageLayoutTemplatesResponseSchema,
  pagePanelStructureResponseSchema,
  pageSchema,
  pageSkeletonResponseSchema,
  pagesResponseSchema,
  panelAssignmentsResponseSchema,
  panelSchema,
  panelsResponseSchema,
  sceneSchema,
  scenesResponseSchema,
  saveAndGeneratePageResponseSchema,
  pushTokenRegistrationSchema,
  storyCollaborationEventSchema,
  storyEpisodeImprovementSchema,
  workSchema,
  worksResponseSchema
} from '@/domain/apiSchemas';
import type {
  AccountDeletionPreviewRecord,
  AccountDeletionResultRecord,
  BalloonRecord,
  BillingBalanceRecord,
  ChapterRecord,
  CompositionRecord,
  CurrentSessionRecord,
  CreateEpisodeExportPayload,
  CreateEpisodeExportResultRecord,
  EntityRecord,
  EntityReferenceGenerationAvailabilityRecord,
  EntityStateRecord,
  EntityReferenceSetRecord,
  EpisodeRecord,
  ExportJobRecord,
  GenerationJobRecord,
  GenerationJobsResponseRecord,
  GenerationJobStatus,
  GenerationJobType,
  MobilePurchaseAccountBindingRecord,
  MobileStoreProductCatalogRecord,
  MobileStorePurchaseResultRecord,
  MobileStoreRestoreResultRecord,
  OrganizationInvitationPreviewRecord,
  OrganizationAuditLogRecord,
  OrganizationBillingSummaryRecord,
  OrganizationCheckoutRecord,
  OrganizationCreditBalanceRecord,
  OrganizationInvitationRecord,
  OrganizationInvoiceRecord,
  OrganizationMemberRecord,
  OrganizationSubscriptionPlanRecord,
  OrganizationUsageEventRecord,
  OrganizationUsageSummaryRecord,
  OrganizationWorkspaceDetailRecord,
  OrganizationWorkspaceRecord,
  PageGenerationReadinessRecord,
  PageLayoutTemplateRecord,
  PageRecord,
  PageSkeletonResultRecord,
  PanelFrameRecord,
  PushTokenRegistrationRecord,
  PanelRecord,
  SaveAndGeneratePageResultRecord,
  SceneRecord,
  StoryCollaborationInput,
  StoryEpisodeImprovementRecord,
  UiLanguage,
  WorkRecord
} from '@/domain/types';
import type {
  ApplyPageLayoutTemplatePayload,
  ConfirmEntityReferencePayload,
  CreateChapterPayload,
  CreateEntityPayload,
  CreateEntityReferenceUploadPayload,
  CreateEntityStatePayload,
  CreateOrganizationPayload,
  CreateOrganizationCreditCheckoutPayload,
  CreateOrganizationInvitationPayload,
  CreateOrganizationSubscriptionCheckoutPayload,
  CreateEpisodePayload,
  CreatePanelPayload,
  CreateScenePayload,
  CreateWorkPayload,
  GeneratePageSkeletonPayload,
  ImportEntityImagePayload,
  PushTokenRegistrationPayload,
  RestoreMobilePurchasesPayload,
  ReplacePanelAssignmentsPayload,
  UpdateChapterPayload,
  UpdateEntityPayload,
  UpdateEntityStatePayload,
  UpdateOrganizationMemberPayload,
  UpdateOrganizationPayload,
  UpdateEpisodePayload,
  UpdatePagePayload,
  UpdatePanelPayload,
  UpdateScenePayload,
  UpdateWorkPayload,
  VerifyAppleMobilePurchasePayload,
  VerifyGoogleMobilePurchasePayload
} from '@/domain/payloads';
import type { AtomicSaveAndGeneratePayload } from '@/domain/pageAtomicGeneration';
import {
  generationJobCompatibilitySchema,
  type CompatibleGenerationJobRecord,
} from '@/domain/generationJobCompatibility';
import { config } from '@/lib/config';
import { recordOperationalMetric } from '@/lib/operationalEvents';
import {
  requestTimeoutMs,
  SSE_IDLE_TIMEOUT_MS,
  STORY_AI_WRITE_TIMEOUT_MS,
} from '@/lib/requestPolicy';

export type CharacterSuggestion = EpisodeCharacterSuggestion;

type JsonRequestInit = Omit<RequestInit, 'body'> & { body?: unknown; timeoutMs?: number };

type StoryCollaborationRequest = StoryCollaborationInput & { language: UiLanguage };

export type AiContentReportKind = 'generated_image' | 'story_proposal';
export type OrganizationSafetyReportTargetKind = 'workspace_content' | 'member';
export type PanelFrameUpdateInput = Omit<PanelFrameRecord, 'id' | 'page_id'> & {
  id?: string;
};

const panelFrameUpdateInput = (frame: PanelFrameUpdateInput): PanelFrameUpdateInput => ({
  ...(frame.id === undefined ? {} : { id: frame.id }),
  panel_id: frame.panel_id,
  vertices: frame.vertices,
  border_style: frame.border_style,
  border_width: frame.border_width,
  border_color: frame.border_color,
  z_index: frame.z_index,
  reading_order: frame.reading_order,
});

export interface AiContentReportReceipt {
  report_id: string;
  status: 'received';
}

const aiContentReportRequestSchema = z
  .object({
    content_kind: z.enum(['generated_image', 'story_proposal']),
    content_id: z.string().uuid().optional(),
    reason: z.literal('unsafe_or_inappropriate')
  })
  .strict();

const aiContentReportReceiptSchema = z
  .object({
    report_id: z.string().uuid(),
    status: z.literal('received')
  })
  .strict();

const organizationSafetyReportRequestSchema = z
  .object({
    organization_id: z.string().uuid(),
    target_kind: z.enum(['workspace_content', 'member']),
    reason: z.literal('unsafe_or_inappropriate')
  })
  .strict();

export interface BlobResponse {
  blob: Blob;
  contentType: string | null;
}

export interface SseHandlers {
  onMessage: (data: unknown) => void;
  onError?: (error: unknown) => void;
  onDone?: () => void;
  signal?: AbortSignal;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string | null;
  public readonly requestId: string | null;
  public readonly retryAfterSeconds: number | null;
  public readonly retryAtMs: number | null;

  public constructor(
    message: string,
    status: number,
    code: string | null,
    requestId: string | null = null,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
    const effectiveRetryAfterSeconds =
      retryAfterSeconds ?? (status === 429 ? 5 : null);
    this.retryAtMs =
      effectiveRetryAfterSeconds === null
        ? null
        : Date.now() + effectiveRetryAfterSeconds * 1_000;
  }
}

const retryAfterSecondsFrom = (response: Response): number | null => {
  const value = response.headers.get('retry-after')?.trim() ?? '';
  if (!/^\d{1,4}$/u.test(value)) {
    return null;
  }
  const seconds = Number(value);
  return Number.isSafeInteger(seconds)
    ? Math.min(Math.max(seconds, 1), 3_600)
    : null;
};

const isLegacyEntityUpdateContractError = (error: unknown): error is ApiError => {
  if (
    !(error instanceof ApiError) ||
    error.status !== 422 ||
    error.code !== 'VALIDATION_ERROR'
  ) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes('unrecognized key') &&
    message.includes('expected_updated_at')
  );
};

const organizationQuery = (organizationId?: string | null): string => {
  if (organizationId === undefined || organizationId === null || organizationId.trim().length === 0) {
    return '';
  }
  return `?organization_id=${encodeURIComponent(organizationId)}`;
};

const generationBatchListQuery = (
  workId: string,
  episodeId?: string | null,
  organizationId?: string | null,
): string => {
  const params = new URLSearchParams({ work_id: workId });
  if (episodeId !== undefined && episodeId !== null) params.set('episode_id', episodeId);
  if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
    params.set('organization_id', organizationId);
  }
  return `?${params.toString()}`;
};

const episodeContractQuery = (organizationId: string | null | undefined, version2: boolean): string => {
  const params = new URLSearchParams();
  if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
    params.set('organization_id', organizationId);
  }
  if (version2) params.set('version', '2');
  const query = params.toString();
  return query.length === 0 ? '' : `?${query}`;
};

const characterSuggestionCapabilitiesSchema = z.object({
  enabled: z.boolean(),
}).strict();

const characterSuggestionRequestSchema = z.object({
  version: z.number().int().min(0),
  production_notes_enabled: z.boolean().optional(),
}).strict();

export interface CharacterSuggestionCapabilities {
  enabled: boolean;
}

export type { CharacterAutofillResult } from '@/domain/characterAutofillContract';

export interface ProductionNotesCapabilities {
  enabled: boolean;
}

export type StoryEpisodeImprovementWithProductionNotes = StoryEpisodeImprovementRecord & {
  production_notes?: string[];
};

export interface ListPageInput {
  organizationId?: string | null;
  limit: number;
  cursor?: string | null;
}

const listPageQuery = (input: ListPageInput): string => {
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
    throw new RangeError('List page limit must be an integer from 1 to 100');
  }
  if (
    input.cursor !== undefined &&
    input.cursor !== null &&
    (input.cursor.length === 0 || input.cursor.length > 1024)
  ) {
    throw new RangeError('List page cursor must contain 1 to 1024 characters');
  }

  const params = new URLSearchParams();
  if (
    input.organizationId !== undefined &&
    input.organizationId !== null &&
    input.organizationId.trim().length > 0
  ) {
    params.set('organization_id', input.organizationId);
  }
  params.set('limit', String(input.limit));
  if (input.cursor !== undefined && input.cursor !== null) {
    params.set('cursor', input.cursor);
  }
  return `?${params.toString()}`;
};

export interface ListJobsInput {
  organizationId?: string | null;
  limit?: number;
  cursor?: string | null;
  statuses?: readonly GenerationJobStatus[];
  jobTypes?: readonly GenerationJobType[];
}

const jobListQuery = (input: ListJobsInput): string => {
  const params = new URLSearchParams();
  params.set('job_contract', 'v2');
  if (input.organizationId !== undefined && input.organizationId !== null && input.organizationId.trim().length > 0) {
    params.set('organization_id', input.organizationId);
  }
  if (input.limit !== undefined) {
    params.set('limit', String(input.limit));
  }
  if (input.cursor !== undefined && input.cursor !== null && input.cursor.length > 0) {
    params.set('cursor', input.cursor);
  }
  if (input.statuses !== undefined && input.statuses.length > 0) {
    params.set('status', input.statuses.join(','));
  }
  if (input.jobTypes !== undefined && input.jobTypes.length > 0) {
    params.set('type', input.jobTypes.join(','));
  }
  const query = params.toString();
  return query.length === 0 ? '' : `?${query}`;
};

export class LyraMobileApiClient {
  private readonly tokenProvider: () => string | null;
  private readonly tokenRefreshProvider: (() => Promise<string | null>) | null;
  private readonly baseUrl: string;

  public constructor(
    tokenProvider: () => string | null,
    tokenRefreshProvider: (() => Promise<string | null>) | null = null
  ) {
    this.tokenProvider = tokenProvider;
    this.tokenRefreshProvider = tokenRefreshProvider;
    this.baseUrl = config.apiBaseUrl;
  }

  public getGoogleAuthCapabilities(): Promise<GoogleAuthCapabilities> {
    return this.request('/api/auth/capabilities?version=2', googleAuthCapabilitiesSchema);
  }

  /** Additive agent transport shares the existing token refresh, timeout and error policy. */
  public agentRequest<T>(path: string, schema: z.ZodType<T>, init: JsonRequestInit = {}): Promise<T> {
    if (!path.startsWith('/api/agent/')) {
      return Promise.reject(new Error('Invalid agent API path'));
    }
    return this.request(path, schema, init);
  }

  public startGoogleIdentityLink(input: GoogleLinkStartBody): Promise<GoogleLinkStart> {
    const body = googleLinkStartBodySchema.parse(input);
    return this.request('/api/auth/identity-links/google/start', googleLinkStartSchema, { method: 'POST', body });
  }

  public getGoogleIdentityLinkStatus(challengeId: string): Promise<GoogleLinkStatus> {
    const id = z.uuid().parse(challengeId);
    return this.request(`/api/auth/identity-links/google/${id}`, googleLinkStatusSchema);
  }

  public getCurrentSession(): Promise<CurrentSessionRecord> {
    return this.request('/api/me', currentSessionSchema);
  }

  public submitAiContentReport(
    contentKind: AiContentReportKind,
    contentId?: string | null
  ): Promise<AiContentReportReceipt> {
    const parsed = aiContentReportRequestSchema.safeParse({
      content_kind: contentKind,
      ...(contentId === undefined || contentId === null ? {} : { content_id: contentId }),
      reason: 'unsafe_or_inappropriate'
    });
    if (!parsed.success) {
      throw new RangeError('AI content report must contain a supported category and optional UUID.');
    }
    return this.request('/api/ai-content-reports', aiContentReportReceiptSchema, {
      method: 'POST',
      body: parsed.data
    }, 202);
  }

  public submitOrganizationSafetyReport(
    organizationId: string,
    targetKind: OrganizationSafetyReportTargetKind
  ): Promise<AiContentReportReceipt> {
    const parsed = organizationSafetyReportRequestSchema.safeParse({
      organization_id: organizationId,
      target_kind: targetKind,
      reason: 'unsafe_or_inappropriate'
    });
    if (!parsed.success) {
      throw new RangeError('Organization safety report must contain a valid organization and supported target.');
    }
    return this.request(
      '/api/organization-safety-reports',
      aiContentReportReceiptSchema,
      { method: 'POST', body: parsed.data },
      202
    );
  }

  public async getEntityReferenceGenerationAvailability(): Promise<EntityReferenceGenerationAvailabilityRecord> {
    try {
      return await this.request(
        '/api/entities/reference-generation-availability',
        entityReferenceGenerationAvailabilitySchema
      );
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 422 &&
        error.code === 'VALIDATION_ERROR' &&
        error.message.toLowerCase().includes('id must be a valid uuid')
      ) {
        return { enabled: true };
      }
      throw error;
    }
  }

  public getMobilePurchaseBinding(): Promise<MobilePurchaseAccountBindingRecord> {
    return this.request('/api/mobile-purchases/binding', mobilePurchaseAccountBindingSchema);
  }

  public async getMobileStoreProductCatalog(
    store: MobileStoreProductCatalogRecord['store']
  ): Promise<MobileStoreProductCatalogRecord> {
    const catalog = await this.request(
      `/api/mobile-purchases/catalog/${encodeURIComponent(store)}`,
      mobileStoreProductCatalogSchema
    );
    if (catalog.store !== store) {
      throw new ApiError(
        'API response did not match the expected contract.',
        502,
        'INVALID_API_RESPONSE'
      );
    }
    return catalog;
  }

  public verifyAppleMobilePurchase(
    body: VerifyAppleMobilePurchasePayload
  ): Promise<MobileStorePurchaseResultRecord> {
    return this.request('/api/mobile-purchases/apple/verify', mobileStorePurchaseResultSchema, {
      method: 'POST',
      body
    });
  }

  public verifyGoogleMobilePurchase(
    body: VerifyGoogleMobilePurchasePayload
  ): Promise<MobileStorePurchaseResultRecord> {
    return this.request('/api/mobile-purchases/google/verify', mobileStorePurchaseResultSchema, {
      method: 'POST',
      body
    });
  }

  public restoreMobilePurchases(
    body: RestoreMobilePurchasesPayload
  ): Promise<MobileStoreRestoreResultRecord> {
    return this.request('/api/mobile-purchases/restore', mobileStoreRestoreResultSchema, {
      method: 'POST',
      body
    });
  }

  public previewOrganizationInvitation(token: string): Promise<OrganizationInvitationPreviewRecord> {
    return this.request(
      `/api/organization-invitations/${encodeURIComponent(token)}`,
      organizationInvitationPreviewSchema
    );
  }

  public acceptOrganizationInvitation(token: string): Promise<OrganizationWorkspaceRecord> {
    return this.request('/api/organization-invitations/accept', organizationWorkspaceSchema, {
      method: 'POST',
      body: { token }
    });
  }

  public createOrganization(body: CreateOrganizationPayload): Promise<OrganizationWorkspaceDetailRecord> {
    return this.request('/api/organizations', organizationWorkspaceDetailSchema, {
      method: 'POST',
      body
    });
  }

  /**
   * The caller must pass the organization selected from the authenticated
   * session. Backend membership checks remain the authorization boundary.
   */
  public getOrganizationWorkspace(organizationId: string): Promise<OrganizationWorkspaceDetailRecord> {
    return this.request(`/api/organizations/${encodeURIComponent(organizationId)}`, organizationWorkspaceDetailSchema);
  }

  public updateOrganization(
    organizationId: string,
    body: UpdateOrganizationPayload
  ): Promise<OrganizationWorkspaceDetailRecord['organization']> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}`,
      organizationUpdateResponseSchema,
      { method: 'PATCH', body }
    );
  }

  public async getOrganizationMembers(organizationId: string): Promise<{ members: OrganizationMemberRecord[] }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/members`,
      organizationMembersResponseSchema
    );
    return { members: response.members };
  }

  public async getOrganizationMembersPage(
    organizationId: string,
    input: ListPageInput
  ): Promise<{ members: OrganizationMemberRecord[]; next_cursor: string | null }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/members${listPageQuery(input)}`,
      organizationMembersResponseSchema
    );
    return { members: response.members, next_cursor: null };
  }

  public updateOrganizationMember(
    organizationId: string,
    memberId: string,
    body: UpdateOrganizationMemberPayload
  ): Promise<OrganizationMemberRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(memberId)}`,
      organizationMemberUpdateResponseSchema,
      { method: 'PATCH', body }
    );
  }

  public removeOrganizationMember(organizationId: string, memberId: string): Promise<void> {
    return this.requestVoid(
      `/api/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' }
    );
  }

  public async getOrganizationInvitations(organizationId: string): Promise<{ invitations: OrganizationInvitationRecord[] }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invitations`,
      organizationInvitationsResponseSchema
    );
    return { invitations: response.invitations };
  }

  public async getOrganizationInvitationsPage(
    organizationId: string,
    input: ListPageInput
  ): Promise<{ invitations: OrganizationInvitationRecord[]; next_cursor: string | null }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invitations${listPageQuery(input)}`,
      organizationInvitationsResponseSchema
    );
    return { invitations: response.invitations, next_cursor: null };
  }

  public async createOrganizationInvitation(
    organizationId: string,
    body: CreateOrganizationInvitationPayload
  ): Promise<OrganizationInvitationRecord> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invitations`,
      organizationInvitationActionResponseSchema,
      { method: 'POST', body }
    );
    return response.invitation;
  }

  public async resendOrganizationInvitation(
    organizationId: string,
    invitationId: string
  ): Promise<OrganizationInvitationRecord> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}/resend`,
      organizationInvitationActionResponseSchema,
      { method: 'POST' }
    );
    return response.invitation;
  }

  public async revokeOrganizationInvitation(
    organizationId: string,
    invitationId: string
  ): Promise<OrganizationInvitationRecord> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invitations/${encodeURIComponent(invitationId)}/revoke`,
      organizationInvitationUpdateResponseSchema,
      { method: 'POST' }
    );
    return response.invitation;
  }

  public getOrganizationCreditBalance(organizationId: string): Promise<OrganizationCreditBalanceRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/credits/balance`,
      organizationCreditBalanceSchema
    );
  }

  public getOrganizationPlans(organizationId: string): Promise<{ subscription_plans: OrganizationSubscriptionPlanRecord[] }> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/billing/plans`,
      organizationPlansResponseSchema
    );
  }

  public getOrganizationBillingSummary(organizationId: string): Promise<OrganizationBillingSummaryRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/billing`,
      organizationBillingSummarySchema
    );
  }

  public createOrganizationSubscriptionCheckout(
    organizationId: string,
    body: CreateOrganizationSubscriptionCheckoutPayload
  ): Promise<OrganizationCheckoutRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/billing/checkout/subscription`,
      organizationSubscriptionCheckoutSchema,
      { method: 'POST', body }
    );
  }

  public createOrganizationCreditCheckout(
    organizationId: string,
    body: CreateOrganizationCreditCheckoutPayload
  ): Promise<OrganizationCheckoutRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/billing/checkout/credits`,
      organizationCreditCheckoutSchema,
      { method: 'POST', body }
    );
  }

  public createOrganizationCustomerPortal(organizationId: string): Promise<OrganizationCheckoutRecord> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/billing/customer-portal`,
      organizationCustomerPortalSchema,
      { method: 'POST' }
    );
  }

  public getOrganizationInvoices(organizationId: string): Promise<{ invoices: OrganizationInvoiceRecord[] }> {
    return this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/invoices`,
      organizationInvoicesResponseSchema,
      { method: 'GET' }
    );
  }

  public async getOrganizationUsage(organizationId: string): Promise<{
    usage_events: OrganizationUsageEventRecord[];
    summary: OrganizationUsageSummaryRecord;
  }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/usage`,
      organizationUsageResponseSchema
    );
    return {
      usage_events: response.usage_events.map(({ generation_job_id: _generationJobId, metadata: _metadata, ...event }) => event),
      summary: response.summary
    };
  }

  public async getOrganizationUsagePage(
    organizationId: string,
    input: ListPageInput
  ): Promise<{
    usage_events: OrganizationUsageEventRecord[];
    summary: OrganizationUsageSummaryRecord;
    next_cursor: string | null;
  }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/usage${listPageQuery(input)}`,
      organizationUsageResponseSchema
    );
    return {
      usage_events: response.usage_events.map(
        ({ generation_job_id: _generationJobId, metadata: _metadata, ...event }) => event
      ),
      summary: response.summary,
      next_cursor: null
    };
  }

  public async getOrganizationAuditLogs(organizationId: string): Promise<{ audit_logs: OrganizationAuditLogRecord[] }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/audit-logs`,
      organizationAuditLogsResponseSchema
    );
    return {
      audit_logs: response.audit_logs.map(({ actor_user_id: _actorUserId, target_id: _targetId, metadata: _metadata, ...log }) => log)
    };
  }

  public async getOrganizationAuditLogsPage(
    organizationId: string,
    input: ListPageInput
  ): Promise<{ audit_logs: OrganizationAuditLogRecord[]; next_cursor: string | null }> {
    const response = await this.request(
      `/api/organizations/${encodeURIComponent(organizationId)}/audit-logs${listPageQuery(input)}`,
      organizationAuditLogsResponseSchema
    );
    return {
      audit_logs: response.audit_logs.map(
        ({ actor_user_id: _actorUserId, target_id: _targetId, metadata: _metadata, ...log }) => log
      ),
      next_cursor: null
    };
  }

  public async getWorks(organizationId?: string | null): Promise<{ works: WorkRecord[] }> {
    const response = await this.request(
      `/api/works${organizationQuery(organizationId)}`,
      worksResponseSchema
    );
    return { works: response.works };
  }

  public async getWorksPage(
    input: ListPageInput
  ): Promise<{ works: WorkRecord[]; next_cursor: string | null }> {
    const response = await this.request(`/api/works${listPageQuery(input)}`, worksResponseSchema);
    return { works: response.works, next_cursor: response.next_cursor ?? null };
  }

  public getWork(workId: string, organizationId?: string | null): Promise<WorkRecord> {
    return this.request(
      `/api/works/${encodeURIComponent(workId)}${organizationQuery(organizationId)}`,
      workSchema
    );
  }

  public async bootstrapWork(body: WorkBootstrapPayload, organizationId?: string | null): Promise<WorkBootstrapResult> {
    const payload = bootstrapWorkBodySchema.parse(body);
    return this.request(
      `/api/work-bootstraps${organizationQuery(organizationId)}`,
      workBootstrapResultSchema.refine(result => result.mode === payload.mode, 'Bootstrap mode does not match'),
      { method: 'POST', body: payload },
      201,
    );
  }

  public async getWorkCreationMetadata(
    workIds: readonly string[],
    organizationId?: string | null,
  ): Promise<{ metadata: WorkCreationMetadata[] }> {
    const ids = [...new Set(z.array(z.uuid()).parse([...workIds]))];
    const metadata: WorkCreationMetadata[] = [];
    const maxIdsPerRequest = 100;
    for (let index = 0; index < ids.length; index += maxIdsPerRequest) {
      const batch = ids.slice(index, index + maxIdsPerRequest);
      const query = new URLSearchParams({ work_ids: batch.join(',') });
      if (organizationId) query.set('organization_id', organizationId);
      const response = await this.request(
        `/api/work-creation-metadata?${query.toString()}`,
        workCreationMetadataResponseSchema.refine(result => result.metadata.every(item => batch.includes(item.work_id)), 'Unexpected work metadata'),
      );
      metadata.push(...response.metadata);
    }
    return { metadata };
  }

  public createWork(body: CreateWorkPayload, organizationId?: string | null): Promise<WorkRecord> {
    const requestBody =
      organizationId === undefined || organizationId === null || organizationId.trim().length === 0
        ? body
        : { ...body, organization_id: organizationId };
    return this.request('/api/works', workSchema, { method: 'POST', body: requestBody });
  }

  public updateWork(workId: string, body: UpdateWorkPayload, organizationId?: string | null): Promise<WorkRecord> {
    return this.request(`/api/works/${workId}${organizationQuery(organizationId)}`, workSchema, {
      method: 'PUT',
      body
    });
  }

  public getChapters(workId: string, organizationId?: string | null): Promise<{ chapters: ChapterRecord[] }> {
    return this.request(`/api/works/${workId}/chapters${organizationQuery(organizationId)}`, chaptersResponseSchema);
  }

  public createChapter(
    workId: string,
    body: CreateChapterPayload,
    organizationId?: string | null
  ): Promise<ChapterRecord> {
    return this.request(`/api/works/${workId}/chapters${organizationQuery(organizationId)}`, chapterSchema, {
      method: 'POST',
      body
    });
  }

  public updateChapter(
    chapterId: string,
    body: UpdateChapterPayload,
    organizationId?: string | null
  ): Promise<ChapterRecord> {
    return this.request(`/api/chapters/${chapterId}${organizationQuery(organizationId)}`, chapterSchema, {
      method: 'PUT',
      body
    });
  }

  public moveChapter(chapterId: string, direction: 'up' | 'down', organizationId?: string | null): Promise<ChapterRecord> {
    return this.request(`/api/chapters/${chapterId}/move${organizationQuery(organizationId)}`, chapterSchema, {
      method: 'POST',
      body: { direction }
    });
  }

  public deleteChapter(chapterId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/chapters/${chapterId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public getEpisodes(chapterId: string, organizationId?: string | null, version2 = false): Promise<{ episodes: EpisodeRecord[] }> {
    return this.request(`/api/chapters/${chapterId}/episodes${episodeContractQuery(organizationId, version2)}`,
      version2 ? episodesV2ResponseSchema : episodesResponseSchema);
  }

  public createEpisode(
    chapterId: string,
    body: CreateEpisodePayload,
    organizationId?: string | null
  ): Promise<EpisodeRecord> {
    return this.request(`/api/chapters/${chapterId}/episodes${organizationQuery(organizationId)}`, episodeSchema, {
      method: 'POST',
      body
    });
  }

  public updateEpisode(
    episodeId: string,
    body: UpdateEpisodePayload & { production_notes_enabled?: boolean; production_notes?: string[] },
    organizationId?: string | null,
    version2 = false,
  ): Promise<EpisodeRecord> {
    return this.request(`/api/episodes/${episodeId}${episodeContractQuery(organizationId, version2)}`,
      version2 ? episodeV2Schema : episodeSchema, {
      method: 'PUT',
      body
    });
  }

  public moveEpisode(
    episodeId: string,
    direction: 'up' | 'down',
    organizationId?: string | null,
    crossChapter = false
  ): Promise<EpisodeRecord> {
    return this.request(`/api/episodes/${episodeId}/move${organizationQuery(organizationId)}`, episodeSchema, {
      method: 'POST',
      body: crossChapter ? { direction, cross_chapter: true } : { direction }
    });
  }

  public deleteEpisode(episodeId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/episodes/${episodeId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public getPageSkeletonCapabilities(): Promise<PageSkeletonCapabilities> {
    return this.request('/api/story/page-skeleton-capabilities', pageSkeletonCapabilitiesSchema);
  }

  public getCharacterSuggestionCapabilities(): Promise<CharacterSuggestionCapabilities> {
    return this.request(
      '/api/story/character-suggestion-capabilities',
      characterSuggestionCapabilitiesSchema,
    );
  }

  /**
   * Persists every unambiguous named cast member for the selected episode.
   * The server owns matching and state creation; callers must use the current
   * episode version to avoid writing against a stale story draft.
   */
  public getCharacterAutofillCapabilities(): Promise<CharacterSuggestionCapabilities> {
    return this.request(
      '/api/story/character-autofill-capabilities',
      characterSuggestionCapabilitiesSchema,
    );
  }

  public autofillEpisodeCharacters(
    episodeId: string,
    body: { version: number },
    organizationId?: string | null,
  ): Promise<CharacterAutofillResult> {
    const requestBody = z.object({ version: z.number().int().min(0) }).strict().parse(body);
    const params = new URLSearchParams(organizationQuery(organizationId));
    params.set('appearance_review', '1');
    return this.request(
      `/api/episodes/${encodeURIComponent(episodeId)}/character-autofill?${params.toString()}`,
      characterAutofillWithReviewResultSchema,
      { method: 'POST', body: requestBody, timeoutMs: STORY_AI_WRITE_TIMEOUT_MS },
    );
  }

  public approveCharacterAppearance(
    suggestion: Pick<CharacterAppearanceSuggestion, 'entity_id' | 'field' | 'value' | 'expected_updated_at'>,
    organizationId?: string | null,
  ): Promise<EntityRecord> {
    const { entity_id: entityId, field, value, expected_updated_at } = suggestion;
    return this.request(
      `/api/entities/${encodeURIComponent(entityId)}/appearance-review${organizationQuery(organizationId)}`,
      entitySchema,
      { method: 'POST', body: { field, value, expected_updated_at } },
    );
  }

  public getProductionNotesCapabilities(): Promise<ProductionNotesCapabilities> {
    return this.request(
      '/api/story/production-notes-capabilities',
      characterSuggestionCapabilitiesSchema,
    );
  }

  public suggestEpisodeCharacters(
    episodeId: string,
    body: { version: number; production_notes_enabled?: boolean },
    organizationId?: string | null,
  ): Promise<{ version: number; characters: EpisodeCharacterSuggestion[] }> {
    const requestBody = characterSuggestionRequestSchema.parse(body);
    return this.request(
      `/api/episodes/${encodeURIComponent(episodeId)}/character-suggestions${organizationQuery(organizationId)}`,
      characterSuggestionsSchema,
      { method: 'POST', body: requestBody },
    );
  }

  public deleteWork(workId: string, organizationId?: string | null): Promise<WorkDeletionRecord> {
    return this.request(`/api/works/${workId}${organizationQuery(organizationId)}`, workDeletionSchema, { method: 'DELETE' });
  }

  public getWorkDeletion(deletionId: string, organizationId?: string | null): Promise<WorkDeletionRecord> {
    return this.request(`/api/work-deletions/${deletionId}${organizationQuery(organizationId)}`, workDeletionSchema);
  }

  public getWorkDeletions(organizationId?: string | null): Promise<WorkDeletionsRecord> {
    return this.request(`/api/work-deletions${organizationQuery(organizationId)}`, workDeletionsSchema);
  }

  public generatePageSkeleton(
    episodeId: string,
    body: GeneratePageSkeletonPayload,
    organizationId?: string | null
  ): Promise<PageSkeletonResultRecord> {
    return this.request(`/api/episodes/${episodeId}/generate-page-skeleton${organizationQuery(organizationId)}`, pageSkeletonResponseSchema, {
      method: 'POST',
      body
    });
  }

  public improveEpisodeDraft(
    body: {
      episode_id: string;
      instruction: string;
      language: 'ja' | 'en';
      include_production_notes?: true;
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
    },
    organizationId?: string | null
  ): Promise<StoryEpisodeImprovementWithProductionNotes> {
    return this.request(
      `/api/story/improve-episode-draft${organizationQuery(organizationId)}`,
      storyEpisodeImprovementSchema,
      { method: 'POST', body, timeoutMs: STORY_AI_WRITE_TIMEOUT_MS }
    );
  }

  public estimateStoryPages(
    body: {
      episode_id: string;
      production_notes_enabled: boolean;
      language: 'ja' | 'en';
      base_draft: {
        title?: string | null;
        purpose?: string | null;
        story_input_mode: 'full' | 'structured';
        story_full_draft: string | null;
        introduction: string | null;
        middle: string | null;
        climax: string | null;
        ending_hook: string | null;
      };
    },
    organizationId?: string | null,
  ): Promise<StoryPageEstimate> {
    return this.request(
      `/api/story/estimate-pages${organizationQuery(organizationId)}`,
      storyPageEstimateSchema,
      { method: 'POST', body, timeoutMs: STORY_AI_WRITE_TIMEOUT_MS },
    );
  }

  public collaborateStory(
    input: StoryCollaborationRequest,
    organizationId?: string | null
  ): Promise<Record<string, unknown>> {
    let text = '';
    return this.streamStoryCollaboration(
      input,
      {
        onMessage: (data) => {
          if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
            const chunk = (data as { text?: unknown }).text;
            if (typeof chunk === 'string') {
              text += chunk;
            }
          }
        }
      },
      organizationId
    ).then(() => ({ text }));
  }

  public async streamStoryCollaboration(
    input: StoryCollaborationRequest,
    handlers: SseHandlers,
    organizationId?: string | null
  ): Promise<void> {
    return this.stream(`/api/story/collaborate${organizationQuery(organizationId)}`, input, handlers);
  }

  public async getEntities(workId: string, organizationId?: string | null): Promise<{ entities: EntityRecord[] }> {
    const response = await this.request(
      `/api/works/${workId}/entities${organizationQuery(organizationId)}`,
      entitiesResponseSchema
    );
    return { entities: response.entities };
  }

  public async getEntitiesPage(
    workId: string,
    input: ListPageInput
  ): Promise<{ entities: EntityRecord[]; next_cursor: string | null }> {
    const response = await this.request(
      `/api/works/${encodeURIComponent(workId)}/entities${listPageQuery(input)}`,
      entitiesResponseSchema
    );
    return { entities: response.entities, next_cursor: response.next_cursor ?? null };
  }

  public getEntity(entityId: string, organizationId?: string | null): Promise<EntityRecord> {
    return this.request(
      `/api/entities/${encodeURIComponent(entityId)}${organizationQuery(organizationId)}`,
      entitySchema
    );
  }

  public createEntity(workId: string, body: CreateEntityPayload, organizationId?: string | null): Promise<EntityRecord> {
    return this.request(`/api/works/${workId}/entities${organizationQuery(organizationId)}`, entitySchema, {
      method: 'POST',
      body
    });
  }

  public async updateEntity(
    entityId: string,
    body: UpdateEntityPayload,
    organizationId?: string | null
  ): Promise<EntityRecord> {
    try {
      return await this.request(
        `/api/entities/${entityId}${organizationQuery(organizationId)}`,
        entitySchema,
        {
          method: 'PUT',
          body
        }
      );
    } catch (error) {
      if (!isLegacyEntityUpdateContractError(error)) {
        throw error;
      }

      const { expected_updated_at: _expectedUpdatedAt, ...legacyBody } = body;
      void _expectedUpdatedAt;
      return this.request(
        `/api/entities/${entityId}${organizationQuery(organizationId)}`,
        entitySchema,
        {
          method: 'PUT',
          body: legacyBody
        }
      );
    }
  }

  public deleteEntity(entityId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/entities/${entityId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public importEntityImage(body: ImportEntityImagePayload, organizationId?: string | null): Promise<{
    suggested_fields: Record<string, unknown>;
    prompt_supplement: string;
    tmp_image_token: string;
  }> {
    return this.request(`/api/entities/import-image${organizationQuery(organizationId)}`, entityImportResponseSchema, {
      method: 'POST',
      body
    });
  }

  public createEntityReferenceUpload(
    body: CreateEntityReferenceUploadPayload,
    organizationId?: string | null
  ): Promise<{
    upload_url: string;
    upload_token: string;
    expires_at: string;
    upload_headers: {
      'Content-Type': CreateEntityReferenceUploadPayload['mime_type'];
      'x-amz-server-side-encryption': 'AES256';
    };
  }> {
    return this.request(
      `/api/uploads/entity-reference/presign${organizationQuery(organizationId)}`,
      entityReferenceUploadPresignResponseSchema,
      { method: 'POST', body }
    );
  }

  public generateEntityReference(
    entityId: string,
    body: Record<string, unknown> = {},
    organizationId?: string | null
  ): Promise<{ job_id: string }> {
    return this.request(`/api/entities/${entityId}/generate-reference${organizationQuery(organizationId)}`, jobAcceptedSchema, {
      method: 'POST',
      body
    });
  }

  public getEntityReferenceSet(entityId: string, organizationId?: string | null): Promise<EntityReferenceSetRecord> {
    const params = new URLSearchParams(organizationQuery(organizationId));
    params.set('latest_confirmed_only', 'true');
    return this.request(
      `/api/entities/${entityId}/reference-set?${params.toString()}`,
      entityReferenceSetSchema
    );
  }

  public confirmEntityReference(
    entityId: string,
    body: ConfirmEntityReferencePayload,
    organizationId?: string | null
  ): Promise<EntityReferenceSetRecord> {
    return this.request(
      `/api/entities/${entityId}/reference/confirm${organizationQuery(organizationId)}`,
      entityReferenceSetSchema,
      {
        method: 'POST',
        body
      }
    );
  }

  public deleteEntityReference(entityId: string, refId: string, organizationId?: string | null): Promise<EntityReferenceSetRecord> {
    const params = new URLSearchParams(organizationQuery(organizationId));
    params.set('latest_confirmed_only', 'true');
    return this.request(
      `/api/entities/${entityId}/reference/${encodeURIComponent(refId)}?${params.toString()}`,
      entityReferenceSetSchema,
      { method: 'DELETE' }
    );
  }

  public getEntityStates(
    entityId: string,
    organizationId?: string | null,
  ): Promise<{ entity_states: EditableEntityState[] }> {
    return this.request(`/api/entities/${entityId}/states${organizationQuery(organizationId)}`, entityStatesResponseSchema);
  }

  public saveNamedEntityState(
    entityId: string,
    stateId: string | null,
    body: NamedEntityStatePayload,
    organizationId?: string | null
  ): Promise<EditableEntityState> {
    return this.request(
      `/api/entities/${entityId}/states${stateId === null ? '' : `/${stateId}`}${organizationQuery(organizationId)}`,
      entityStateSchema,
      { method: stateId === null ? 'POST' : 'PUT', body }
    );
  }

  public generateEntityStateReference(
    entityId: string,
    stateId: string,
    organizationId?: string | null
  ): Promise<z.infer<typeof entityStateReferenceGenerationResponseSchema>> {
    return this.request(`/api/entities/${entityId}/states/${stateId}/generate-reference${organizationQuery(organizationId)}`, entityStateReferenceGenerationResponseSchema, { method: 'POST', body: {} });
  }

  public confirmEntityStateReference(
    entityId: string,
    stateId: string,
    body: z.infer<typeof confirmEntityStateReferenceBodySchema>,
    organizationId?: string | null
  ): Promise<z.infer<typeof entityStateReferenceResponseSchema>> {
    return this.request(`/api/entities/${entityId}/states/${stateId}/reference/confirm${organizationQuery(organizationId)}`, entityStateReferenceResponseSchema, { method: 'POST', body });
  }

  public createEntityState(
    entityId: string,
    body: CreateEntityStatePayload,
    organizationId?: string | null,
  ): Promise<EntityStateRecord> {
    return this.request(`/api/entities/${entityId}/states${organizationQuery(organizationId)}`, entityStateSchema, {
      method: 'POST',
      body,
    });
  }

  public updateEntityState(
    entityId: string,
    stateId: string,
    body: UpdateEntityStatePayload,
    organizationId?: string | null,
  ): Promise<EntityStateRecord> {
    return this.request(
      `/api/entities/${entityId}/states/${stateId}${organizationQuery(organizationId)}`,
      entityStateSchema,
      { method: 'PUT', body },
    );
  }

  public getScenes(episodeId: string, organizationId?: string | null): Promise<{ scenes: SceneRecord[] }> {
    return this.request(`/api/episodes/${episodeId}/scenes${organizationQuery(organizationId)}`, scenesResponseSchema);
  }

  public createScene(
    episodeId: string,
    body: CreateScenePayload,
    organizationId?: string | null
  ): Promise<SceneRecord> {
    return this.request(`/api/episodes/${episodeId}/scenes${organizationQuery(organizationId)}`, sceneSchema, {
      method: 'POST',
      body
    });
  }

  public updateScene(sceneId: string, body: UpdateScenePayload, organizationId?: string | null): Promise<SceneRecord> {
    return this.request(`/api/scenes/${sceneId}${organizationQuery(organizationId)}`, sceneSchema, {
      method: 'PUT',
      body
    });
  }

  public deleteScene(sceneId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/scenes/${sceneId}${organizationQuery(organizationId)}`, {
      method: 'DELETE'
    });
  }

  public async getPages(episodeId: string, organizationId?: string | null): Promise<{ pages: PageRecord[] }> {
    const response = await this.request(
      `/api/episodes/${episodeId}/pages${organizationQuery(organizationId)}`,
      pagesResponseSchema
    );
    return { pages: response.pages };
  }

  public async getPagesPage(
    episodeId: string,
    input: ListPageInput
  ): Promise<{ pages: PageRecord[]; next_cursor: string | null }> {
    const response = await this.request(
      `/api/episodes/${encodeURIComponent(episodeId)}/pages${listPageQuery(input)}`,
      pagesResponseSchema
    );
    return { pages: response.pages, next_cursor: response.next_cursor ?? null };
  }

  public getPage(pageId: string, organizationId?: string | null): Promise<PageRecord> {
    return this.request(
      `/api/pages/${encodeURIComponent(pageId)}${organizationQuery(organizationId)}`,
      pageSchema
    );
  }

  public async getGenerationBatchCapabilities(organizationId?: string | null): Promise<GenerationBatchCapabilities | null> {
    try {
      return await this.request(
        `/api/generation-batch-capabilities${organizationQuery(organizationId)}`,
        generationBatchCapabilitiesSchema,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  public createGenerationBatchQuote(input: GenerationBatchQuoteRequest, organizationId?: string | null): Promise<GenerationBatch> {
    return this.request(`/api/generation-batch-quotes${organizationQuery(organizationId)}`, generationBatchSchema, {
      method: 'POST', body: generationBatchQuoteRequestSchema.parse(input),
    });
  }

  public acceptGenerationBatch(batchId: string, input: GenerationBatchAcceptRequest, organizationId?: string | null): Promise<GenerationBatch> {
    return this.request(`/api/generation-batches/${encodeURIComponent(batchId)}/accept${organizationQuery(organizationId)}`, generationBatchSchema, {
      method: 'POST', body: generationBatchAcceptRequestSchema.parse(input),
    });
  }

  public async listGenerationBatches(workId: string, episodeId?: string | null, organizationId?: string | null): Promise<GenerationBatch[]> {
    const response = await this.request(`/api/generation-batches${generationBatchListQuery(workId, episodeId, organizationId)}`, generationBatchesSchema);
    return response.batches;
  }

  public getGenerationBatch(batchId: string, organizationId?: string | null): Promise<GenerationBatch> {
    return this.request(`/api/generation-batches/${encodeURIComponent(batchId)}${organizationQuery(organizationId)}`, generationBatchSchema);
  }

  public async cancelGenerationBatch(batchId: string, organizationId?: string | null): Promise<GenerationBatch> {
    const response = await this.request(`/api/generation-batches/${encodeURIComponent(batchId)}/cancel${organizationQuery(organizationId)}`, generationBatchCancelResponseSchema, { method: 'POST' });
    return response.batch;
  }

  public resumeGenerationBatch(batchId: string, input: GenerationBatchResumeRequest, organizationId?: string | null): Promise<GenerationBatch> {
    return this.request(`/api/generation-batches/${encodeURIComponent(batchId)}/resume${organizationQuery(organizationId)}`, generationBatchSchema, {
      method: 'POST', body: generationBatchResumeRequestSchema.parse(input),
    });
  }

  public createEpisodeExport(
    episodeId: string,
    body: CreateEpisodeExportPayload,
    idempotencyKey: string,
    organizationId?: string | null
  ): Promise<CreateEpisodeExportResultRecord> {
    return this.request(
      `/api/episodes/${episodeId}/exports${organizationQuery(organizationId)}`,
      createEpisodeExportResponseSchema,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body
      }
    );
  }

  public getExportJob(jobId: string, organizationId?: string | null): Promise<ExportJobRecord> {
    const params = new URLSearchParams(organizationQuery(organizationId));
    params.set('export_contract', 'v2');
    return this.request(
      `/api/exports/${jobId}?${params.toString()}`,
      episodeExportStatusResponseSchema
    );
  }

  public updatePage(pageId: string, body: UpdatePagePayload, organizationId?: string | null): Promise<PageRecord> {
    return this.request(`/api/pages/${pageId}${organizationQuery(organizationId)}`, pageSchema, { method: 'PUT', body });
  }

  public getPageGenerationReadiness(
    pageId: string,
    organizationId?: string | null
  ): Promise<PageGenerationReadinessRecord> {
    return this.request(
      `/api/pages/${pageId}/generation-readiness${organizationQuery(organizationId)}`,
      pageGenerationReadinessSchema
    );
  }

  public saveAndGeneratePage(
    pageId: string,
    body: AtomicSaveAndGeneratePayload,
    idempotencyKey: string,
    organizationId?: string | null
  ): Promise<SaveAndGeneratePageResultRecord> {
    return this.request(
      `/api/pages/${pageId}/save-and-generate${organizationQuery(organizationId)}`,
      saveAndGeneratePageResponseSchema,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body
      }
    );
  }

  public createPageGenerationQuote(
    input: GenerationQuoteRequest & { operation: 'page_generate' | 'page_regenerate' },
    organizationId?: string | null
  ): Promise<GenerationQuote> {
    return this.createGenerationQuote(input, organizationId);
  }

  public createGenerationQuote(input: GenerationQuoteRequest, organizationId?: string | null): Promise<GenerationQuote> {
    return this.request(`/api/generation-quotes${organizationQuery(organizationId)}`, generationQuoteResponseSchema, {
      method: 'POST', body: generationQuoteRequestSchema.parse(input)
    });
  }

  public async createPreferredGenerationQuote(
    input: GenerationQuoteRequest,
    organizationId?: string | null,
  ): Promise<GenerationQuote> {
    if (input.operation === 'entity_import_analysis' || input.image_model !== undefined) {
      return this.createGenerationQuote(input, organizationId);
    }
    let preferred: 'gpt-image-2' | 'gpt-image-2.5-sunburst' = 'gpt-image-2';
    try {
      const capability = await this.request(
        `/api/generation-quote-capabilities${organizationQuery(organizationId)}`,
        z.object({ image_model: z.enum(['gpt-image-2', 'gpt-image-2.5-sunburst']) }).strict(),
      );
      preferred = capability.image_model;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }
    const quote = await this.createGenerationQuote(
      preferred === 'gpt-image-2.5-sunburst' ? { ...input, image_model: preferred } : input,
      organizationId,
    );
    if (quote.image_model !== preferred) {
      throw new ApiError('API response did not match the requested image model.', 502, 'INVALID_API_RESPONSE');
    }
    return quote;
  }

  public acceptGenerationQuote(quoteId: string, input: GenerationQuoteAcceptance, organizationId?: string | null): Promise<GenerationQuoteReceipt> {
    return this.request(`/api/generation-quotes/${encodeURIComponent(quoteId)}/accept${organizationQuery(organizationId)}`, generationQuoteReceiptSchema, {
      method: 'POST', body: generationQuoteAcceptanceSchema.parse(input)
    });
  }

  public getGenerationQuote(quoteId: string, organizationId?: string | null): Promise<GenerationQuoteReceipt> {
    return this.request(`/api/generation-quotes/${encodeURIComponent(quoteId)}${organizationQuery(organizationId)}`, generationQuoteReceiptSchema);
  }

  public getPageLayoutTemplates(): Promise<{ templates: PageLayoutTemplateRecord[] }> {
    return this.request('/api/page-layout-templates', pageLayoutTemplatesResponseSchema);
  }

  public autofillEpisodePagesFromStory(
    episodeId: string,
    language: 'ja' | 'en',
    organizationId?: string | null,
    stateOptions?: EpisodeStateAutofillRequestOptions,
    applyProductionNotes = false,
  ): Promise<{ job_id: string }> {
    return this.request(
      `/api/episodes/${episodeId}/autofill-pages-from-story${organizationQuery(organizationId)}`,
      jobAcceptedSchema,
      {
      method: 'POST',
      body: {
        language,
        ...stateOptions,
        ...(applyProductionNotes ? { production_notes_version: 'v1' } : {}),
      }
      }
    );
  }

  public retryEpisodeStoryAutofillJob(
    jobId: string,
    organizationId?: string | null,
  ): Promise<{ job_id: string }> {
    return this.request(
      `/api/jobs/${encodeURIComponent(jobId)}/retry${organizationQuery(organizationId)}`,
      jobAcceptedSchema,
      { method: 'POST' },
    );
  }

  public autofillPageFromScenes(
    pageId: string,
    language: 'ja' | 'en',
    organizationId?: string | null
  ): Promise<{
    updated_panel_count: number;
    filled_field_count: number;
    compiler_used: boolean;
    compiler_provider: 'openai' | 'fallback';
    compiler_model: string | null;
    compiler_prompt_version: string | null;
    compiler_error: string | null;
  }> {
    return this.request(`/api/pages/${pageId}/autofill-from-scenes${organizationQuery(organizationId)}`, pageAutofillResponseSchema, {
      method: 'POST',
      body: { language }
    });
  }

  public generatePage(
    pageId: string,
    organizationId?: string | null,
    renderStyle?: 'monochrome'
  ): Promise<{ job_id: string }> {
    return this.request(`/api/pages/${pageId}/generate${organizationQuery(organizationId)}`, jobAcceptedSchema, {
      method: 'POST',
      body: renderStyle === 'monochrome' ? { render_style: 'monochrome' } : undefined
    });
  }

  public confirmPage(pageId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/pages/${pageId}/confirm${organizationQuery(organizationId)}`, { method: 'POST' });
  }

  public reopenPage(pageId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/pages/${pageId}/reopen${organizationQuery(organizationId)}`, { method: 'POST' });
  }

  public getPanels(pageId: string, organizationId?: string | null): Promise<{ panels: PanelRecord[] }> {
    return this.request(`/api/pages/${pageId}/panels${organizationQuery(organizationId)}`, panelsResponseSchema);
  }

  public insertPanelAfter(
    pageId: string,
    body: InsertPanelAfterPayload,
    organizationId?: string | null
  ): Promise<PanelStructureResult> {
    return this.request(`/api/pages/${pageId}/panel-structure${organizationQuery(organizationId)}`, pagePanelStructureResponseSchema, {
      method: 'PUT',
      body
    });
  }

  public updatePanelStructure(pageId: string, body: PanelStructurePayload, organizationId?: string | null): Promise<PanelStructureResult> {
    return this.request(`/api/pages/${pageId}/panel-structure${organizationQuery(organizationId)}`, pagePanelStructureResponseSchema, {
      method: 'PUT', body
    });
  }

  public createPanel(pageId: string, body: CreatePanelPayload, organizationId?: string | null): Promise<PanelRecord> {
    return this.request(`/api/pages/${pageId}/panels${organizationQuery(organizationId)}`, panelSchema, {
      method: 'POST',
      body
    });
  }

  public updatePanel(panelId: string, body: UpdatePanelPayload, organizationId?: string | null): Promise<PanelRecord> {
    return this.request(`/api/panels/${panelId}${organizationQuery(organizationId)}`, panelSchema, {
      method: 'PUT',
      body
    });
  }

  public deletePanel(panelId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/panels/${panelId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public reorderPanels(
    pageId: string,
    panelIds: string[],
    organizationId?: string | null
  ): Promise<{ panels: PanelRecord[] }> {
    return this.request(`/api/pages/${pageId}/panels/order${organizationQuery(organizationId)}`, panelsResponseSchema, {
      method: 'PUT',
      body: { panel_ids: panelIds }
    });
  }

  public replacePanelAssignments(
    panelId: string,
    body: ReplacePanelAssignmentsPayload,
    organizationId?: string | null
  ): Promise<{ entities: PanelRecord['entities'] }> {
    return this.request(
      `/api/panels/${panelId}/entities${organizationQuery(organizationId)}`,
      panelAssignmentsResponseSchema,
      { method: 'PUT', body }
    );
  }

  public getFrames(pageId: string, organizationId?: string | null): Promise<{ frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/frames${organizationQuery(organizationId)}`, framesResponseSchema);
  }

  public applyPageLayoutTemplate(
    pageId: string,
    body: ApplyPageLayoutTemplatePayload,
    organizationId?: string | null
  ): Promise<{ template_id: string; panel_count: number; created_panel_count: number; deleted_panel_count: number; frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/layout-template${organizationQuery(organizationId)}`, layoutTemplateResponseSchema, {
      method: 'POST',
      body
    });
  }

  public applyFrameTemplate(
    pageId: string,
    templateId: string,
    organizationId?: string | null
  ): Promise<{ template_id: string; panel_count: number; frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/frames/apply-template${organizationQuery(organizationId)}`, frameTemplateResponseSchema, {
      method: 'POST',
      body: { template_id: templateId }
    });
  }

  public replaceFrames(
    pageId: string,
    body: { frames: PanelFrameUpdateInput[] },
    organizationId?: string | null
  ): Promise<{ frames: PanelFrameRecord[] }> {
    return this.request(`/api/pages/${pageId}/frames${organizationQuery(organizationId)}`, framesResponseSchema, {
      method: 'PUT',
      body: { frames: body.frames.map(panelFrameUpdateInput) }
    });
  }

  public getBalloons(
    pageId: string,
    organizationId?: string | null
  ): Promise<{ balloons: BalloonRecord[] }> {
    return this.request(`/api/pages/${pageId}/balloons${organizationQuery(organizationId)}`, balloonsResponseSchema);
  }

  public createBalloon(
    pageId: string,
    body: Record<string, unknown>,
    organizationId?: string | null
  ): Promise<BalloonRecord> {
    return this.request(`/api/pages/${pageId}/balloons${organizationQuery(organizationId)}`, balloonSchema, {
      method: 'POST',
      body
    });
  }

  public updateBalloon(
    balloonId: string,
    body: Record<string, unknown>,
    organizationId?: string | null
  ): Promise<BalloonRecord> {
    return this.request(`/api/balloons/${balloonId}${organizationQuery(organizationId)}`, balloonSchema, {
      method: 'PUT',
      body
    });
  }

  public deleteBalloon(balloonId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/balloons/${balloonId}${organizationQuery(organizationId)}`, {
      method: 'DELETE'
    });
  }

  public autoBalloons(
    pageId: string,
    organizationId?: string | null
  ): Promise<{ balloons: BalloonRecord[] }> {
    return this.request(`/api/pages/${pageId}/auto-balloons${organizationQuery(organizationId)}`, balloonsResponseSchema, {
      method: 'POST'
    });
  }

  public getCompositions(): Promise<{ compositions: CompositionRecord[] }> {
    return this.request('/api/compositions', compositionsResponseSchema);
  }

  public async exportPageImage(pageId: string, organizationId?: string | null): Promise<BlobResponse> {
    const response = await this.fetchWithAuthRetry(
      `/api/pages/${pageId}/export-image${organizationQuery(organizationId)}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }
    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type')
    };
  }

  public async exportEntityReferenceImage(
    entityId: string,
    refId: string,
    organizationId?: string | null
  ): Promise<BlobResponse> {
    const response = await this.fetchWithAuthRetry(
      `/api/entities/${entityId}/reference/${encodeURIComponent(refId)}/image${organizationQuery(organizationId)}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }
    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type')
    };
  }

  public async exportEntityReferenceCandidateImage(
    entityId: string,
    candidateToken: string,
    organizationId?: string | null
  ): Promise<BlobResponse> {
    const params = new URLSearchParams({ candidate_token: candidateToken });
    if (organizationId !== undefined && organizationId !== null && organizationId.trim().length > 0) {
      params.set('organization_id', organizationId);
    }
    const response = await this.fetchWithAuthRetry(
      `/api/entities/${entityId}/reference-candidate-image?${params.toString()}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      throw await this.toApiError(response);
    }
    return {
      blob: await response.blob(),
      contentType: response.headers.get('Content-Type')
    };
  }

  public getJob(
    jobId: string,
    organizationId?: string | null
  ): Promise<CompatibleGenerationJobRecord> {
    return this.request(
      `/api/jobs/${jobId}${jobListQuery({ organizationId })}`,
      generationJobCompatibilitySchema
    );
  }

  public listJobs(input: ListJobsInput = {}): Promise<GenerationJobsResponseRecord> {
    return this.request(`/api/jobs${jobListQuery(input)}`, generationJobsResponseSchema);
  }

  public cancelJob(jobId: string, organizationId?: string | null): Promise<GenerationJobRecord> {
    return this.request(`/api/jobs/${jobId}/cancel${jobListQuery({ organizationId })}`, generationJobSchema, {
      method: 'POST'
    });
  }

  public hideJob(jobId: string, organizationId?: string | null): Promise<void> {
    return this.requestVoid(`/api/jobs/${jobId}${organizationQuery(organizationId)}`, { method: 'DELETE' });
  }

  public registerPushToken(
    payload: PushTokenRegistrationPayload
  ): Promise<PushTokenRegistrationRecord> {
    return this.request('/api/push-tokens', pushTokenRegistrationSchema, {
      method: 'POST',
      body: payload
    });
  }

  public removePushToken(installationId: string): Promise<void> {
    return this.requestVoid(
      `/api/push-tokens/${encodeURIComponent(installationId)}`,
      { method: 'DELETE' }
    );
  }

  /** Account deletion is always personal. Do not attach organization_id to these endpoints. */
  public getAccountDeletionPreview(): Promise<AccountDeletionPreviewRecord> {
    return this.request('/api/account/deletion', accountDeletionPreviewSchema);
  }

  /** A 409 response is an expected blocked result, not a transport failure. */
  public async requestAccountDeletion(input: {
    confirmation: 'DELETE';
    acknowledge_personal_subscriptions: boolean;
    acknowledge_store_billing: boolean;
    acknowledge_personal_assets: boolean;
  }): Promise<AccountDeletionResultRecord> {
    const response = await this.fetchWithAuthRetry('/api/account/deletion', {
      method: 'POST',
      body: input
    });
    if (response.status !== 200 && response.status !== 202 && response.status !== 409) {
      throw await this.toApiError(response);
    }

    let body: unknown;
    try {
      body = (await response.json()) as unknown;
    } catch {
      throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
    }
    const parsed = accountDeletionResultSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
    }
    return parsed.data;
  }

  public getBalance(): Promise<BillingBalanceRecord> {
    return this.request('/api/billing/balance', billingBalanceSchema);
  }

  private async request<T>(
    path: string,
    schema: ZodType<T>,
    init: JsonRequestInit = {},
    expectedStatus?: number
  ): Promise<T> {
    const response = await this.fetchWithAuthRetry(path, init);
    if (!response.ok) {
      throw await this.toApiError(response);
    }
    if (expectedStatus !== undefined && response.status !== expectedStatus) {
      throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
    }
    let body: unknown;
    try {
      body = (await response.json()) as unknown;
    } catch {
      throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
    }
    return parsed.data;
  }

  private async stream(path: string, body: unknown, handlers: SseHandlers): Promise<void> {
    try {
      const response = await this.fetchWithAuthRetry(path, {
        method: 'POST',
        body,
        signal: handlers.signal
      });
      if (!response.ok) {
        throw await this.toApiError(response);
      }

      const bodyWithReader = response.body as ReadableStream<Uint8Array> | null;
      if (bodyWithReader === null || typeof bodyWithReader.getReader !== 'function') {
        this.parseSseText(await response.text(), handlers);
        handlers.onDone?.();
        return;
      }

      const reader = bodyWithReader.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await this.readStreamChunk(reader, handlers.signal);
        if (done) {
          if (buffer.trim().length > 0) {
            this.parseSseText(buffer, handlers);
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundaryIndex = buffer.indexOf('\n\n');
        while (boundaryIndex >= 0) {
          const message = buffer.slice(0, boundaryIndex);
          buffer = buffer.slice(boundaryIndex + 2);
          this.parseSseText(message, handlers);
          boundaryIndex = buffer.indexOf('\n\n');
        }
      }

      handlers.onDone?.();
    } catch (error) {
      handlers.onError?.(error);
      throw error;
    }
  }

  private parseSseText(text: string, handlers: SseHandlers): void {
    const normalized = text.replace(/\r\n/g, '\n');
    const messages = normalized.includes('\n\n') ? normalized.split('\n\n') : [normalized];

    messages.forEach((message) => {
      let eventName = 'message';
      const dataLines: string[] = [];

      message.split('\n').forEach((line) => {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        }
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      });

      if (dataLines.length === 0) {
        return;
      }

      const rawData = dataLines.join('\n');
      const data = this.parseSseJson(rawData);
      const parsed = storyCollaborationEventSchema.safeParse({
        event: eventName,
        data
      });
      if (!parsed.success) {
        throw new ApiError('API response did not match the expected contract.', 502, 'INVALID_API_RESPONSE');
      }
      if (parsed.data.event === 'error') {
        throw new ApiError(parsed.data.data.message, 500, 'SSE_ERROR');
      }
      if (parsed.data.event === 'done') {
        return;
      }
      handlers.onMessage(parsed.data.data);
    });
  }

  private parseSseJson(data: string): unknown {
    try {
      return JSON.parse(data) as unknown;
    } catch {
      return { text: data };
    }
  }

  private async requestVoid(path: string, init: JsonRequestInit = {}): Promise<void> {
    const response = await this.fetchWithAuthRetry(path, init);
    if (!response.ok) {
      throw await this.toApiError(response);
    }
  }

  private async fetchWithAuthRetry(path: string, init: JsonRequestInit): Promise<Response> {
    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && !onlineManager.isOnline()) {
      throw new ApiError('The device is offline.', 0, 'NETWORK_OFFLINE');
    }
    const response = await this.fetchWithTimeout(path, init);
    if (response.status !== 401 || this.tokenRefreshProvider === null) {
      return response;
    }

    let refreshedToken: string | null;
    try {
      refreshedToken = await this.tokenRefreshProvider();
    } catch {
      return response;
    }
    if (refreshedToken === null) {
      return response;
    }
    return this.fetchWithTimeout(path, init, refreshedToken);
  }

  private async fetchWithTimeout(
    path: string,
    init: JsonRequestInit,
    tokenOverride?: string | null
  ): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const externalSignal = init.signal;
    const abortFromExternalSignal = (): void => controller.abort();
    if (externalSignal?.aborted) {
      controller.abort();
    } else {
      externalSignal?.addEventListener('abort', abortFromExternalSignal, { once: true });
    }
    const timeoutId = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      init.timeoutMs ?? requestTimeoutMs(init.method)
    );
    try {
      return await fetch(
        this.toUrl(path),
        this.buildRequest({ ...init, signal: controller.signal }, tokenOverride)
      );
    } catch (error) {
      if (timedOut && !externalSignal?.aborted) {
        throw new ApiError('Request timed out.', 0, 'REQUEST_TIMEOUT');
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', abortFromExternalSignal);
    }
  }

  private async readStreamChunk(
    reader: ReadableStreamDefaultReader<Uint8Array>,
    signal: AbortSignal | undefined
  ): Promise<ReadableStreamReadResult<Uint8Array>> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let abortListener: (() => void) | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        void reader.cancel();
        reject(new DOMException('SSE stream was idle for too long.', 'AbortError'));
      }, SSE_IDLE_TIMEOUT_MS);
      if (signal !== undefined) {
        abortListener = () => {
          void reader.cancel();
          reject(new DOMException('SSE stream was cancelled.', 'AbortError'));
        };
        signal.addEventListener('abort', abortListener, { once: true });
      }
    });
    try {
      return await Promise.race([reader.read(), timeout]);
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (abortListener !== null) {
        signal?.removeEventListener('abort', abortListener);
      }
    }
  }

  private buildRequest(init: JsonRequestInit, tokenOverride?: string | null): RequestInit {
    const headers = new Headers(init.headers);
    headers.set('X-Lyra-Credit-Recovery', '1');
    const token = tokenOverride === undefined ? this.tokenProvider() : tokenOverride;
    if (token !== null) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const { timeoutMs: _timeoutMs, ...requestInit } = init;
    void _timeoutMs;
    return {
      ...requestInit,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body)
    };
  }

  private toUrl(path: string): string {
    const trimmedBaseUrl = this.baseUrl.replace(/\/+$/, '');
    return `${trimmedBaseUrl}${path}`;
  }

  private async toApiError(response: Response): Promise<ApiError> {
    let body: unknown = null;
    try {
      body = (await response.json()) as unknown;
    } catch {
      body = null;
    }
    const parsed = apiErrorBodySchema.safeParse(body);
    const error = new ApiError(
      parsed.success ? parsed.data.error?.message ?? `API request failed with status ${response.status}` : `API request failed with status ${response.status}`,
      response.status,
      parsed.success ? parsed.data.error?.code ?? null : null,
      response.headers.get('x-request-id'),
      retryAfterSecondsFrom(response)
    );
    if (error.status === 401) {
      recordOperationalMetric({
        name: 'auth_failure',
        requestId: error.requestId,
        status: 401
      });
    }
    return error;
  }
}
