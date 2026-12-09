import { randomUUID } from 'node:crypto';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import { ConflictError, NotFoundError, ValidationError } from '../../domain/errors/index.js';
import { agentPresentationOperation, parseAgentCommand, type AgentCommand } from '../../domain/agent/AgentCommand.js';
import {
  AGENT_PROPOSAL_TTL_MS, canonicalHash, canonicalJson, validateCommandDependencies,
} from '../../domain/agent/AgentPolicy.js';
import {
  PostgresAgentWorkRepository, snapshotRevision, type AgentResourceSnapshot,
  type AgentWorkScope,
} from '../../repositories/AgentWorkRepository.js';
import type { AgentPlan } from './AgentPlanner.js';
import type {
  AgentActorScope, AgentChatRecord, AgentProposalItemRecord, AgentProposalRecord,
  AgentRepositoryPort, AgentRunClaim,
} from './AgentRepository.js';
import { toAgentProposalDigestPayload } from './AgentRepository.js';
import { AgentMutationService } from './AgentMutationService.js';
import { agentCommandApproval } from './AgentCreativeToolRegistry.js';

export interface AgentProposalPricingPort {
  quote(input: {
    scope: AgentWorkScope;
    command: AgentCommand;
    baseRevision: string;
    dependencies?: Array<{id: string; command: AgentCommand}>;
  }): Promise<{ amountCredits: number; generationTerms?: AgentApprovedGenerationTerms }>;
}

export interface AgentProposalScopePort {
  isOutsideScope(input: { scope: AgentWorkScope; chat: AgentChatRecord; command: AgentCommand }): Promise<boolean>;
  readGenerationBase?(input: {
    scope: AgentWorkScope;
    command: Extract<AgentCommand, { operation: 'generate_page' | 'generate_reference' }>;
    resolvedTargetId?: string;
    client?: DatabaseClient;
  }): Promise<AgentGenerationBaseRevision>;
}

export interface AgentGenerationBaseRevision {
  targetRevision: string;
  entities: Array<{
    entityId: string;
    entityRevision: string;
    referenceFingerprint: string | null;
    referenceTargetRevision: string | null;
  }>;
}

export interface AgentApprovedGenerationTerms {
  imageModel: string;
  amountCredits: number;
}

export interface AgentSettingsRevisionPort {
  read(client: DatabaseClient, input: AgentActorScope & { chatId: string }): Promise<{
    settingsVersion: number;
    maxSelfRegenerations: number;
  } | null>;
}

export interface AgentProposalCreateInput {
  scope: AgentWorkScope;
  chat: AgentChatRecord;
  claim: AgentRunClaim;
  plan: AgentPlan;
  continuationStepId?: string;
  automatic?: boolean;
  protocolVersion?: 1 | 2;
  requiredFollowupStepId?: string;
}

interface ProposedBase {
  revision: string;
  resourceKey: string;
  beforeSummary: string;
  beforeValues: Record<string, unknown>;
  generationBase?: AgentGenerationBaseRevision;
}

export interface AgentApprovedCommandEnvelope {
  approved_command: AgentCommand;
  before_values: Record<string, unknown>;
  continues_step_id?: string;
  generation_base?: AgentGenerationBaseRevision;
  generation_terms?: { image_model: string; amount_credits: number };
  required_followup_step_id?: string;
}

export class AgentProposalService {
  public constructor(
    private readonly repository: AgentRepositoryPort,
    private readonly database: DatabaseClient & TransactionRunner,
    private readonly mutation: AgentMutationService,
    private readonly pricing: AgentProposalPricingPort,
    private readonly scopePolicy: AgentProposalScopePort,
    private readonly settings: AgentSettingsRevisionPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async create(input: AgentProposalCreateInput): Promise<AgentProposalRecord> {
    if (input.plan.kind !== 'propose' || input.plan.operations.length === 0) {
      throw new ValidationError('A mutation proposal requires at least one operation');
    }
    validateCommandDependencies(input.plan.operations);
    if (input.protocolVersion === 2 && input.plan.operations.length !== 1) {
      throw new ValidationError('Orihime requires exactly one operation per proposal');
    }
    if (input.protocolVersion === 2 && input.plan.operations.some((operation) => isAutoConfirmBatchCommand(operation.command))) {
      throw new ValidationError('Orihime generates batch images individually with approval and image adoption');
    }
    if (input.protocolVersion === 2 && input.plan.operations.some((operation) =>
      operation.command.operation === 'update_settings'
      && operation.command.payload.max_self_regenerations > 2)) {
      throw new ValidationError('Orihime v2 allows at most two self-regenerations');
    }
    if (input.continuationStepId !== undefined) {
      const previous = (await this.repository.listSteps({...input.scope,runId:input.claim.run.id})).find((step) => step.id === input.continuationStepId);
      const next = input.plan.operations[0]?.command;
      if (input.plan.operations.length !== 1 || previous === undefined || previous.status === 'completed'
        || (next?.operation !== 'generate_page' && next?.operation !== 'generate_reference') || previous.operation !== next.operation) {
        throw new ValidationError('Additional approval must continue one unfinished generation step');
      }
    }
    const existing = await this.repository.listProposals({
      actorUserId: input.scope.actorUserId,
      organizationId: input.scope.organizationId,
      runId: input.claim.run.id,
    });
    const version = (existing.at(-1)?.version ?? 0) + 1;
    const idMap = new Map<string, string>(input.plan.operations.map((operation) => [operation.id, randomUUID()]));
    const lastByResource = new Map<string, string>();
    const items: Array<Omit<AgentProposalItemRecord, 'proposalId'>> = [];
    let outsideScope = false;
    let allCommandsAutomatic = true;

    for (const [ordinal, operation] of input.plan.operations.entries()) {
      const command = remapGenerationDependencies(operation.command, operation.dependsOn, idMap);
      allCommandsAutomatic &&= agentCommandApproval(command) === 'automatic';
      const base = await this.readBase(input.scope, input.chat, command);
      const quote = await this.pricing.quote({ scope: input.scope, command, baseRevision: base.revision,
        dependencies: input.plan.operations.filter((candidate) => operation.dependsOn.includes(candidate.id))
          .map((candidate) => ({id:idMap.get(candidate.id)!,command:remapGenerationDependencies(candidate.command,candidate.dependsOn,idMap)})),
      });
      if (!Number.isFinite(quote.amountCredits) || quote.amountCredits < 0) throw new ValidationError('Invalid agent operation price');
      const generationTerms = command.operation === 'generate_page' || command.operation === 'generate_reference'
        ? requireGenerationTerms(quote) : undefined;
      const itemId = idMap.get(operation.id)!;
      const dependencies = operation.dependsOn.map((id) => idMap.get(id)!);
      const previousResourceItem = lastByResource.get(base.resourceKey);
      if (previousResourceItem !== undefined && !dependencies.includes(previousResourceItem)) dependencies.push(previousResourceItem);
      lastByResource.set(base.resourceKey, itemId);
      outsideScope ||= await this.scopePolicy.isOutsideScope({ scope: input.scope, chat: input.chat, command });
      items.push({
        id: itemId,
        ordinal,
        operation: agentPresentationOperation(command),
        targetType: targetType(command),
        targetId: command.target_id,
        baseRevision: base.revision,
        label: operation.label,
        beforeSummary: base.beforeSummary,
        afterSummary: boundedSummary(operation.label, command),
        amountCredits: quote.amountCredits,
        dependsOn: dependencies,
        command: { ...toApprovedCommandEnvelope(command, base.beforeValues, input.continuationStepId, base.generationBase, generationTerms),
          ...(input.requiredFollowupStepId === undefined ? {} : { required_followup_step_id: input.requiredFollowupStepId }) },
      });
    }
    validateCommandDependencies(items);
    const expiresAt = new Date(this.now().getTime() + AGENT_PROPOSAL_TTL_MS);
    const proposal = {
      version,
      summary: input.plan.summary,
      impact: input.plan.impact,
      outsideScope,
      amountCredits: items.reduce((total, item) => total + item.amountCredits, 0),
      expiresAt,
      items,
    };
    return this.repository.createProposal({
      runId: input.claim.run.id,
      leaseToken: input.claim.leaseToken,
      ...proposal,
      digest: canonicalHash(toAgentProposalDigestPayload(proposal)),
      message: input.plan.message,
      automaticallyApproved: input.automatic === true && input.continuationStepId === undefined
        && allCommandsAutomatic && !outsideScope && proposal.amountCredits === 0,
    });
  }

  public async createSettings(input: {
    scope: AgentWorkScope;
    chat: AgentChatRecord;
    claim: AgentRunClaim;
    maxSelfRegenerations: number;
  }): Promise<AgentProposalRecord> {
    const command: AgentCommand = {
      operation: 'update_settings', target_id: input.chat.id,
      payload: { max_self_regenerations: input.maxSelfRegenerations },
    };
    return this.create({
      scope: input.scope,
      chat: input.chat,
      claim: input.claim,
      plan: {
        kind: 'propose',
        message: `自動再生成の上限を${input.maxSelfRegenerations}回に変更します。内容を確認してください。`,
        summary: 'チャットの自動再生成回数を変更',
        impact: 'このチャットで今後生成する画像の自動再生成上限が変わります。',
        operations: [{ id: randomUUID(), label: '自動再生成上限を変更', command, dependsOn: [] }],
      },
    });
  }

  public async preflight(
    client: DatabaseClient,
    scope: AgentWorkScope,
    proposal: AgentProposalRecord,
  ): Promise<'valid' | 'stale'> {
    for (const item of proposal.items) {
      const command = parseStoredCommand(item.command);
      if (command.operation === 'update_settings') {
        const current = await this.settings.read(client, { ...scope, chatId: command.target_id });
        if (current === null || settingsRevision(current.settingsVersion) !== item.baseRevision) return 'stale';
        continue;
      }
      const snapshot = await readCommandSnapshot(client, scope, command, this.mutation);
      if (snapshotRevision(snapshot) !== item.baseRevision) return 'stale';
      if (command.operation === 'generate_page' || command.operation === 'generate_reference') {
        const approved = readApprovedGenerationBase(item.command);
        const current = await this.requireGenerationBase({ scope, command,client });
        if (canonicalJson(current) !== canonicalJson(approved)) return 'stale';
      }
    }
    return 'valid';
  }

  private async readBase(scope: AgentWorkScope, chat: AgentChatRecord, command: AgentCommand): Promise<ProposedBase> {
    if (command.operation === 'update_settings') {
      if (command.target_id !== chat.id) throw new NotFoundError('Agent chat settings target not found');
      return {
        revision: settingsRevision(chat.settingsVersion),
        resourceKey: `chat:${chat.id}`,
        beforeSummary: canonicalJson({ max_self_regenerations: chat.maxSelfRegenerations, settings_version: chat.settingsVersion }),
        beforeValues: { max_self_regenerations: chat.maxSelfRegenerations, settings_version: chat.settingsVersion },
      };
    }
    const snapshot = await this.database.transaction((client) => readCommandSnapshot(client, scope, command, this.mutation));
    const revision = snapshotRevision(snapshot);
    const generationBase = command.operation === 'generate_page' || command.operation === 'generate_reference'
      ? await this.requireGenerationBase({ scope, command }) : undefined;
    if (generationBase !== undefined && generationBase.targetRevision !== revision) {
      throw new ConflictError('Generation approval inputs changed while the proposal was created');
    }
    return {
      revision,
      resourceKey: `${snapshot.kind}:${snapshot.id}`,
      beforeSummary: boundedBeforeSummary(snapshot, command),
      beforeValues: changedBeforeValues(snapshot, command),
      ...(generationBase === undefined ? {} : { generationBase }),
    };
  }

  private requireGenerationBase(input:{
    scope:AgentWorkScope;
    command:Extract<AgentCommand,{operation:'generate_page'|'generate_reference'}>;
    client?:DatabaseClient;
  }):Promise<AgentGenerationBaseRevision>{
    if(this.scopePolicy.readGenerationBase===undefined)throw new ConflictError('Generation approval revision service is unavailable');
    return this.scopePolicy.readGenerationBase(input);
  }
}

export function isAutoConfirmBatchCommand(command: AgentCommand): boolean {
  return command.operation === 'execute_work_action'
    && (command.payload.action === 'accept_generation_batch' || command.payload.action === 'resume_generation_batch');
}

function remapGenerationDependencies(command: AgentCommand, dependencies: readonly string[], ids: ReadonlyMap<string, string>): AgentCommand {
  const resolve = (id: string): string => {
    const stored = ids.get(id);
    if (stored === undefined || !dependencies.includes(id)) throw new ValidationError('A generation reference must name an explicit proposal dependency');
    return stored;
  };
  if (command.operation === 'generate_reference' && command.payload.created_by_item !== undefined) {
    return { ...command, payload: { ...command.payload, created_by_item: resolve(command.payload.created_by_item) } };
  }
  if (command.operation === 'generate_page') {
    return { ...command, payload: { ...command.payload, source_candidate_items: command.payload.source_candidate_items.map(resolve) } };
  }
  return command;
}

export async function readCommandSnapshot(
  client: DatabaseClient, scope: AgentWorkScope, command: AgentCommand, mutation: AgentMutationService, lock = false,
): Promise<AgentResourceSnapshot> {
  if (command.operation !== 'generate_page' && command.operation !== 'generate_reference' && command.operation !== 'update_settings'
    && command.operation !== 'autofill_episode_characters' && command.operation !== 'generate_episode_page_skeleton'
    && command.operation !== 'autofill_episode_pages_from_story' && command.operation !== 'autofill_page_from_scenes'
    && command.operation !== 'execute_work_action') {
    return mutation.snapshot(client, scope, command, lock);
  }
  const works = new PostgresAgentWorkRepository(client);
  if (command.operation === 'generate_page') return works.snapshot(scope, 'page', command.target_id);
  if (command.operation === 'generate_reference') {
    return works.snapshot(scope, command.payload.created_by_item === undefined ? 'entity' : 'work', command.target_id);
  }
  if (command.operation === 'autofill_page_from_scenes') return works.snapshot(scope, 'page', command.target_id);
  if (command.operation === 'autofill_episode_characters') return works.snapshot(scope, 'episode', command.target_id);
  if (command.operation === 'generate_episode_page_skeleton' || command.operation === 'autofill_episode_pages_from_story') {
    return works.snapshot(scope, 'episode_pages', command.target_id);
  }
  if (command.operation === 'execute_work_action') {
    if (command.payload.action === 'consult_story') return works.snapshot(scope, command.payload.layer, command.target_id, lock, true);
    return works.snapshot(scope, snapshotKindForWorkAction(command.payload.action), command.target_id, lock, true);
  }
  throw new ConflictError('Settings revisions do not use work snapshots');
}

export function parseStoredCommand(value: unknown): AgentCommand {
  if (isRecord(value) && 'approved_command' in value && 'before_values' in value) {
    if (!isRecord(value.before_values)) throw new ValidationError('Approved command before values are invalid');
    return parseAgentCommand(value.approved_command);
  }
  return parseAgentCommand(value);
}

function settingsRevision(version: number): string { return `settings:${version}`; }
export function toApprovedCommandEnvelope(
  command: AgentCommand, beforeValues: Record<string, unknown>, continuationStepId?: string,
  generationBase?: AgentGenerationBaseRevision, generationTerms?: AgentApprovedGenerationTerms,
): AgentApprovedCommandEnvelope {
  return { approved_command: command, before_values: beforeValues,
    ...(continuationStepId === undefined ? {} : {continues_step_id:continuationStepId}),
    ...(generationBase === undefined ? {} : {generation_base:generationBase}),
    ...(generationTerms === undefined ? {} : {generation_terms:{
      image_model:generationTerms.imageModel,amount_credits:generationTerms.amountCredits,
    }}) };
}
export function readApprovedGenerationBase(value: unknown): AgentGenerationBaseRevision {
  if (!isRecord(value) || !isRecord(value.generation_base)) throw new ValidationError('Approved generation inputs are missing');
  const base=value.generation_base;
  if (typeof base.targetRevision!=='string' || base.targetRevision.length<1 || base.targetRevision.length>256
    || !Array.isArray(base.entities) || base.entities.length>100) throw new ValidationError('Approved generation inputs are invalid');
  const entities=base.entities.map((entry) => {
    if (!isRecord(entry) || typeof entry.entityId!=='string' || typeof entry.entityRevision!=='string'
      || (entry.referenceFingerprint!==null && typeof entry.referenceFingerprint!=='string')
      || (entry.referenceTargetRevision!==null && typeof entry.referenceTargetRevision!=='string')) {
      throw new ValidationError('Approved generation entity inputs are invalid');
    }
    return {entityId:entry.entityId,entityRevision:entry.entityRevision,
      referenceFingerprint:entry.referenceFingerprint as string|null,
      referenceTargetRevision:entry.referenceTargetRevision as string|null};
  });
  if (new Set(entities.map((entry)=>entry.entityId)).size!==entities.length) throw new ValidationError('Approved generation entity inputs are duplicated');
  return {targetRevision:base.targetRevision,entities};
}
export function readApprovedGenerationTerms(value: unknown): AgentApprovedGenerationTerms | null {
  if (!isRecord(value) || value.generation_terms === undefined) return null;
  if (!isRecord(value.generation_terms)) throw new ValidationError('Approved generation terms are invalid');
  const terms=value.generation_terms;
  if (typeof terms.image_model !== 'string' || terms.image_model.length < 1 || terms.image_model.length > 256
    || !Number.isSafeInteger(terms.amount_credits) || (terms.amount_credits as number) < 0) {
    throw new ValidationError('Approved generation terms are invalid');
  }
  return {imageModel:terms.image_model,amountCredits:terms.amount_credits as number};
}
export function readGenerationContinuation(value: unknown): string | null {
  if (!isRecord(value) || value.continues_step_id === undefined) return null;
  if (typeof value.continues_step_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value.continues_step_id)) {
    throw new ValidationError('Invalid generation continuation');
  }
  return value.continues_step_id;
}
function boundedSummary(label: string, command: AgentCommand): string {
  return canonicalJson({ label, changes: command.payload }).slice(0, 4000);
}

function requireGenerationTerms(
  quote:{amountCredits:number;generationTerms?:AgentApprovedGenerationTerms},
):AgentApprovedGenerationTerms{
  const terms=quote.generationTerms;
  if(terms===undefined || terms.amountCredits!==quote.amountCredits || typeof terms.imageModel!=='string'
    || terms.imageModel.length<1 || terms.imageModel.length>256 || !Number.isSafeInteger(terms.amountCredits)
    || terms.amountCredits<0) throw new ValidationError('Invalid approved generation terms');
  return terms;
}
export function targetType(command: AgentCommand): AgentProposalItemRecord['targetType'] {
  switch (command.operation) {
    case 'create_entity': return 'work';
    case 'update_entity': return 'entity';
    case 'generate_reference': return command.payload.created_by_item === undefined ? 'entity' : 'work';
    case 'update_story': return command.payload.layer;
    case 'update_panel': return 'panel';
    case 'update_page':
    case 'update_layout':
    case 'generate_page':
    case 'panel_structure': return 'page';
    case 'page_structure': return 'episode';
    case 'autofill_episode_characters':
    case 'generate_episode_page_skeleton':
    case 'autofill_episode_pages_from_story': return 'episode';
    case 'autofill_page_from_scenes': return 'page';
    case 'execute_work_action': return command.payload.action === 'consult_story' ? command.payload.layer : targetTypeForWorkAction(command.payload.action);
    case 'update_settings': return 'chat';
  }
}

export function snapshotKindForWorkAction(action: Extract<AgentCommand, { operation: 'execute_work_action' }>['payload']['action']): AgentResourceSnapshot['kind'] {
  if (action === 'create_chapter' || action === 'quote_generation_batch' || action === 'accept_generation_batch'
    || action === 'resume_generation_batch' || action === 'cancel_generation_batch' || action === 'get_generation_batch_status'
    || action === 'delete_work' || action === 'list_work_deletions' || action === 'get_work_deletion_status'
    || action === 'cancel_job' || action === 'retry_job' || action === 'hide_job') return 'work';
  if (action === 'delete_chapter' || action === 'move_chapter' || action === 'create_episode') return 'chapter';
  if (action === 'delete_episode' || action === 'move_episode' || action === 'create_scene'
    || action === 'update_scene' || action === 'delete_scene' || action === 'export_episode'
    || action === 'suggest_episode_characters' || action === 'estimate_episode_pages' || action === 'improve_episode_draft') return 'episode';
  if (action === 'delete_entity' || action === 'create_entity_state' || action === 'update_entity_state' || action === 'show_entity_images'
    || action === 'delete_entity_reference' || action === 'generate_entity_state_reference' || action === 'confirm_entity_state_reference'
    || action === 'analyze_reference_attachment' || action === 'confirm_reference_attachment'
    || action === 'select_primary_entity_reference' || action === 'apply_entity_appearance_review') return 'entity';
  if (action === 'consult_story') return 'work';
  return 'page';
}

function targetTypeForWorkAction(action: Extract<AgentCommand, { operation: 'execute_work_action' }>['payload']['action']): AgentProposalItemRecord['targetType'] {
  const kind = snapshotKindForWorkAction(action);
  return kind === 'episode_pages' ? 'episode' : kind;
}

function boundedBeforeSummary(snapshot: AgentResourceSnapshot, command: AgentCommand): string {
  return canonicalJson(changedBeforeValues(snapshot, command)).slice(0, 4000);
}

function changedBeforeValues(snapshot: AgentResourceSnapshot, command: AgentCommand): Record<string, unknown> {
  if (command.operation === 'create_entity') {
    return { work_title: snapshot.tables.works?.[0]?.title ?? null, entity_exists: false };
  }
  if (command.operation === 'update_entity') {
    const row = snapshot.tables.entities?.[0] ?? {};
    return projectFields(row, command.payload, {
      structured_fields: 'structured_fields', speech_profile: 'speech_profile',
    });
  }
  if (command.operation === 'update_story') {
    const table = command.payload.layer === 'work' ? snapshot.tables.works
      : command.payload.layer === 'chapter' ? snapshot.tables.chapters : snapshot.tables.episodes;
    return projectFields(table?.[0] ?? {}, command.payload.fields);
  }
  if (command.operation === 'update_panel') {
    const row = snapshot.tables.panels?.find((panel) => panel.id === command.target_id) ?? {};
    return projectFields(row, command.payload);
  }
  if (command.operation === 'update_page') {
    const row = snapshot.tables.pages?.[0] ?? {};
    const current = projectFields(row, command.payload);
    if ('style_reference' in command.payload) current.style_reference = toRecord(row.layout_config).style_reference ?? null;
    return current;
  }
  if (command.operation === 'update_layout') {
    return { frames: snapshot.tables.panel_frames ?? [] };
  }
  if (command.operation === 'page_structure') {
    return { pages: (snapshot.tables.pages ?? []).map((page) => ({ id: page.id, page_number: page.page_number })) };
  }
  if (command.operation === 'panel_structure') {
    return { panels: (snapshot.tables.panels ?? []).map((panel) => ({ id: panel.id, order: panel.order })) };
  }
  if (command.operation === 'generate_page') {
    const page = snapshot.tables.pages?.[0] ?? {};
    return { page_id: page.id, status: page.status, generated_image: page.generated_image ?? null };
  }
  if (command.operation === 'generate_reference') {
    const entity = snapshot.tables.entities?.[0];
    return entity === undefined
      ? { work_id: snapshot.workId, entity_will_be_created_by: command.payload.created_by_item ?? null }
      : { entity_id: entity.id, name: entity.name, reference_generation_requested: false };
  }
  if (command.operation === 'autofill_episode_characters') {
    return { episode: snapshot.tables.episodes?.[0] ?? null, character_autofill_requested: true };
  }
  if (command.operation === 'generate_episode_page_skeleton' || command.operation === 'autofill_episode_pages_from_story') {
    return { pages: (snapshot.tables.pages ?? []).map((page) => ({ id: page.id, page_number: page.page_number, status: page.status })) };
  }
  if (command.operation === 'autofill_page_from_scenes') {
    return { page: snapshot.tables.pages?.[0] ?? null, panels: snapshot.tables.panels ?? [] };
  }
  return {};
}

function projectFields(
  row: Record<string, unknown>, patch: Record<string, unknown>,
  keyMap: Record<string, string> = {},
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const [key, patchValue] of Object.entries(patch)) {
    if (key === 'expected_updated_at') continue;
    const rowKey = keyMap[key] ?? key;
    const current = row[rowKey];
    projected[key] = isRecord(patchValue) && isRecord(current)
      ? projectFields(current, patchValue)
      : current ?? null;
  }
  return projected;
}

function toRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
