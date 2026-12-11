import type { QueryResultRow } from 'pg';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors/index.js';
import { canonicalHash } from '../domain/agent/AgentPolicy.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import {
  PostgresAgentWorkRepository,
  type AgentResourceSnapshot,
} from './AgentWorkRepository.js';

export type AgentArtifactStatus = 'available' | 'candidate' | 'adopted' | 'discarded';
export type AgentArtifactKind = 'reference' | 'candidate';
export type AgentArtifactPurpose = 'character' | 'appearance' | 'composition' | 'style' | 'result';
export type AgentArtifactMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type AgentArtifactIngestTrust = 'user_upload' | 'trusted_saved';
export interface AgentArtifactWorkScope { actorUserId: string; organizationId: string | null; workId: string }
export interface AgentArtifactScope extends AgentArtifactWorkScope { chatId: string }
export interface AgentArtifactActorScope { actorUserId: string; organizationId: string | null }
export interface AgentArtifactReview { passed: boolean; issues: string[] }

export interface AgentPageAdoptionResult {
  artifactBefore: AgentArtifactRecord;
  artifactAfter: AgentArtifactRecord;
  targetBefore: AgentResourceSnapshot;
  targetAfter: AgentResourceSnapshot;
  replayed: boolean;
}

export interface AgentArtifactRecord extends AgentArtifactScope {
  id: string;
  runId: string | null;
  stepId: string | null;
  generationJobId: string | null;
  kind: AgentArtifactKind;
  status: AgentArtifactStatus;
  purpose: AgentArtifactPurpose;
  revision: number;
  targetType: 'entity' | 'page' | null;
  targetId: string | null;
  targetRevision: string | null;
  generationInputRevision: string | null;
  sourceArtifactIds: string[];
  regenerationCount: number;
  provenance: Record<string, unknown>;
  review: AgentArtifactReview | null;
  s3Key: string | null;
  thumbnailS3Key: string | null;
  mimeType: AgentArtifactMimeType;
  sizeBytes: number;
  uploadState: 'pending' | 'ready';
  clientRequestId: string | null;
  contentSha256: string | null;
  adoptionKey: string | null;
  createdAt: Date;
  retainedUntil: Date | null;
}

export interface AgentGenerationQuoteReceipt {
  quoteId: string;
  quoteToken: string;
  artifactId: string;
  requestKey: string | null;
  acceptedJobId: string | null;
  amountCredits: number;
  inputRevision: string;
  imageModel: string | null;
  expiresAt: Date;
}

interface ArtifactRow extends QueryResultRow {
  id: string; chat_id: string; run_id: string | null; step_id: string | null; generation_job_id: string | null;
  owner_user_id: string; organization_id: string | null; work_id: string; kind: AgentArtifactKind; status: AgentArtifactStatus;
  purpose: AgentArtifactPurpose; revision: number; target_type: 'entity' | 'page' | null; target_id: string | null;
  target_revision: string | null; generation_input_revision: string | null; source_artifact_ids: unknown; regeneration_count: number; provenance: unknown; review: unknown;
  s3_key: string | null; thumbnail_s3_key: string | null; mime_type: AgentArtifactMimeType; size_bytes: number;
  upload_state: 'pending' | 'ready'; client_request_id: string | null; content_sha256: string | null; adoption_key: string | null;
  created_at: Date; retained_until: Date | null;
}

interface QuoteReceiptRow extends QueryResultRow {
  quote_id: string; quote_token: string; artifact_id: string; request_key: string | null; accepted_job_id: string | null;
  amount_credits: number; input_revision: string; image_model: string | null; expires_at: Date;
}

export interface PageAdoptionDependencies {
  assignedEntityIds: string[];
  assignedStateIds: string[];
  entities: Record<string, unknown>[];
  referenceSets: Record<string, unknown>[];
  entityStates: Record<string, unknown>[];
}

export class PostgresAgentArtifactRepository {
  public constructor(private readonly client: DatabaseClient & TransactionRunner) {}

  public transaction<T>(work: (client: DatabaseClient) => Promise<T>): Promise<T> {
    return this.client.transaction(work);
  }

  public async reserveUpload(input: AgentArtifactScope & {
    id: string; clientRequestId: string; purpose: AgentArtifactPurpose;
    mimeType: AgentArtifactMimeType; sizeBytes: number; contentSha256: string; ingestTrust?: AgentArtifactIngestTrust;
  }): Promise<{ artifact: AgentArtifactRecord; shouldStore: boolean }> {
    return this.client.transaction(async (client) => {
      const ingestTrust = input.ingestTrust ?? 'user_upload';
      await this.requireCurrentScope(input, client, true);
      await client.query(
        `INSERT INTO agent_image_artifacts(
           id,chat_id,owner_user_id,organization_id,work_id,kind,status,purpose,mime_type,size_bytes,
           upload_state,client_request_id,content_sha256,provenance
         ) VALUES($1,$2,$3,$4,$5,'reference','available',$6,$7,$8,'pending',$9,$10,$11::jsonb)
         ON CONFLICT(chat_id,owner_user_id,client_request_id) WHERE client_request_id IS NOT NULL DO NOTHING`,
        [input.id,input.chatId,input.actorUserId,input.organizationId,input.workId,input.purpose,input.mimeType,input.sizeBytes,input.clientRequestId,input.contentSha256,
          JSON.stringify(ingestTrust === 'trusted_saved' ? { ingest_trust: 'trusted_saved' } : {})],
      );
      const result = await client.query<ArtifactRow>(
        `SELECT artifact.* FROM agent_image_artifacts artifact
         WHERE artifact.chat_id=$1::uuid AND artifact.owner_user_id=$2::uuid AND artifact.client_request_id=$3::uuid
         FOR UPDATE`,
        [input.chatId,input.actorUserId,input.clientRequestId],
      );
      const row = result.rows[0];
      if (row === undefined) throw new ConflictError('Image upload intent could not be saved');
      if (row.work_id !== input.workId || row.organization_id !== input.organizationId || row.purpose !== input.purpose
        || row.mime_type !== input.mimeType || row.size_bytes !== input.sizeBytes || row.content_sha256 !== input.contentSha256
        || artifactIngestTrust(row.provenance) !== ingestTrust) {
        throw new ConflictError('Image upload request was already used with different content');
      }
      if (row.upload_state === 'pending') {
        const operation = await client.query(
          `INSERT INTO work_storage_operations(id,work_id,status) VALUES($1::uuid,$2::uuid,'executing')
           ON CONFLICT(id) DO UPDATE SET status='executing',updated_at=NOW()
           WHERE work_storage_operations.work_id=EXCLUDED.work_id
             AND work_storage_operations.status IN ('executing','unresolved') RETURNING id`,
          [row.id,row.work_id],
        );
        if ((operation.rowCount ?? 0) !== 1) throw new ConflictError('Image upload storage operation is inconsistent');
      }
      return { artifact: mapArtifact(row), shouldStore: row.upload_state !== 'ready' };
    });
  }

  public async finalizeUpload(scope: AgentArtifactScope, artifactId: string, stored: {
    s3Key: string; thumbnailS3Key: string | null;
  }): Promise<AgentArtifactRecord> {
    return this.client.transaction(async (client) => {
      await this.lockUploadSettlementScope(scope, client);
      const locked = await client.query<ArtifactRow>(
        `SELECT artifact.* FROM agent_image_artifacts artifact
         WHERE artifact.id=$1::uuid AND artifact.chat_id=$2::uuid AND artifact.work_id=$3::uuid
           AND artifact.owner_user_id=$4::uuid AND artifact.organization_id IS NOT DISTINCT FROM $5::uuid
           AND artifact.kind='reference' FOR UPDATE`,
        [artifactId,scope.chatId,scope.workId,scope.actorUserId,scope.organizationId],
      );
      const row=locked.rows[0];
      if(row===undefined)throw new ConflictError('Image upload changed while it was being stored');
      const expected=expectedUploadKeys(row);
      if(stored.s3Key!==expected.s3Key||stored.thumbnailS3Key!==expected.thumbnailS3Key){
        throw new ValidationError('Image upload storage key is invalid');
      }
      const operation=await client.query<{status:string}>(
        `SELECT status FROM work_storage_operations WHERE id=$1::uuid AND work_id=$2::uuid FOR UPDATE`,
        [artifactId,scope.workId]);
      const operationStatus=operation.rows[0]?.status;
      if((row.upload_state==='pending'&&operationStatus!=='executing')
        ||(row.upload_state==='ready'&&operationStatus!=='settled')){
        throw new ConflictError('Image upload storage operation is not active');
      }
      let artifact=row;
      if(row.upload_state==='pending'){
        const result=await client.query<ArtifactRow>(
          `UPDATE agent_image_artifacts SET s3_key=$2,thumbnail_s3_key=$3,upload_state='ready',updated_at=NOW()
           WHERE id=$1::uuid AND upload_state='pending' RETURNING *`,[artifactId,stored.s3Key,stored.thumbnailS3Key]);
        if(result.rows[0]===undefined)throw new ConflictError('Image upload changed while it was being stored');
        artifact=result.rows[0];
      }else if(row.s3_key!==stored.s3Key||row.thumbnail_s3_key!==stored.thumbnailS3Key){
        throw new ConflictError('Image upload changed while it was being stored');
      }
      const settled=await client.query(
        `UPDATE work_storage_operations SET status='settled',updated_at=NOW()
         WHERE id=$1::uuid AND work_id=$2::uuid AND status='executing' RETURNING id`,
        [artifactId,scope.workId],
      );
      if(row.upload_state==='pending'&&(settled.rowCount??0)!==1){
        throw new ConflictError('Image upload storage operation is missing');
      }
      return mapArtifact(artifact);
    });
  }

  public async markUploadUnresolved(input:{artifactId:string;workId:string}):Promise<void>{
    await this.client.query(
      `UPDATE work_storage_operations SET status='unresolved',updated_at=NOW()
       WHERE id=$1::uuid AND work_id=$2::uuid AND status='executing'`,[input.artifactId,input.workId]);
  }

  public async create(input: AgentArtifactScope & {
    id: string; kind: AgentArtifactKind; status: 'available' | 'candidate'; purpose: AgentArtifactPurpose;
    mimeType: AgentArtifactMimeType; sizeBytes: number; s3Key?: string | null; thumbnailS3Key?: string | null;
    runId?: string | null; stepId?: string | null; targetType?: 'entity' | 'page' | null; targetId?: string | null;
    targetRevision?: string | null; sourceArtifactIds?: string[]; regenerationCount?: number; provenance?: Record<string, unknown>;
    retainedUntil?: Date | null;
  }): Promise<AgentArtifactRecord> {
    await this.requireCurrentScope(input, this.client);
    const result = await this.client.query<ArtifactRow>(
      `INSERT INTO agent_image_artifacts(
        id,chat_id,run_id,step_id,owner_user_id,organization_id,work_id,kind,status,purpose,mime_type,size_bytes,
        s3_key,thumbnail_s3_key,target_type,target_id,target_revision,source_artifact_ids,regeneration_count,provenance,retained_until
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20::jsonb,$21)
       RETURNING *`,
      [input.id,input.chatId,input.runId??null,input.stepId??null,input.actorUserId,input.organizationId,input.workId,input.kind,input.status,
        input.purpose,input.mimeType,input.sizeBytes,input.s3Key??null,input.thumbnailS3Key??null,input.targetType??null,input.targetId??null,
        input.targetRevision??null,JSON.stringify(input.sourceArtifactIds??[]),input.regenerationCount??0,JSON.stringify(input.provenance??{}),input.retainedUntil??null],
    );
    if (result.rows[0] === undefined) throw new ConflictError('Image artifact could not be saved');
    return mapArtifact(result.rows[0]);
  }

  public async findScoped(
    scope: AgentArtifactScope,
    id: string,
    client: DatabaseClient = this.client,
    lock = false,
  ): Promise<AgentArtifactRecord> {
    await this.requireCurrentScope(scope, client);
    const result = await client.query<ArtifactRow>(
      `SELECT artifact.* FROM agent_image_artifacts artifact
       WHERE artifact.id=$1::uuid AND artifact.chat_id=$2::uuid AND artifact.work_id=$3::uuid
         AND artifact.organization_id IS NOT DISTINCT FROM $4::uuid
       ${lock ? 'FOR UPDATE OF artifact' : ''}`,
      [id,scope.chatId,scope.workId,scope.organizationId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Agent image artifact not found');
    return mapArtifact(result.rows[0]);
  }

  /** Candidate-ID entry point. The work/chat are derived only after current authorization succeeds. */
  public async findForActor(
    scope: AgentArtifactActorScope,
    id: string,
    client: DatabaseClient = this.client,
  ): Promise<AgentArtifactRecord> {
    const result = await client.query<ArtifactRow>(
      `SELECT artifact.* FROM agent_image_artifacts artifact
       JOIN agent_chats chat ON chat.id=artifact.chat_id AND chat.work_id=artifact.work_id AND chat.retired_at IS NULL
       JOIN works work ON work.id=artifact.work_id
       JOIN users actor ON actor.id=$2::uuid
       WHERE artifact.id=$1::uuid AND artifact.organization_id IS NOT DISTINCT FROM $3::uuid
         AND artifact.upload_state='ready' AND work.deletion_started_at IS NULL
         AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
         AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion
           WHERE deletion.work_id=work.id AND deletion.status<>'completed')
         AND (
           ($3::uuid IS NULL AND work.organization_id IS NULL AND work.user_id=$2::uuid)
           OR ($3::uuid IS NOT NULL AND work.organization_id=$3::uuid
             AND EXISTS(SELECT 1 FROM organizations organization WHERE organization.id=$3::uuid
               AND organization.status IN ('active','trialing'))
             AND EXISTS(SELECT 1 FROM organization_members member WHERE member.organization_id=$3::uuid
               AND member.user_id=$2::uuid AND member.status='active'
               AND member.role IN ('owner','admin','editor')))
         )`,
      [id,scope.actorUserId,scope.organizationId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Agent image artifact not found');
    return mapArtifact(result.rows[0]);
  }

  /** Stable editor-content revision used only for candidate adoption. */
  public async readPageTargetRevision(
    scope: AgentArtifactScope,
    pageId: string,
    client: DatabaseClient = this.client,
  ): Promise<string> {
    return (await this.readPageGenerationTarget(scope,pageId,client)).targetRevision;
  }

  public async readPageGenerationTarget(
    scope:AgentArtifactScope,
    pageId:string,
    client:DatabaseClient=this.client,
  ):Promise<{targetRevision:string;operation:'page_generate'|'page_regenerate'}>{
    await this.requireCurrentScope(scope,client);
    const snapshot = await new PostgresAgentWorkRepository(client).snapshot(scope,'page',pageId);
    const dependencies=await this.readPageAdoptionDependencies(scope,snapshot,client,false);
    const page=snapshot.tables.pages?.[0];
    const generated=page?.generated_image;
    const hasOfficial=typeof generated==='object'&&generated!==null&&!Array.isArray(generated)
      && typeof (generated as Record<string,unknown>).s3_key==='string';
    return {targetRevision:fingerprintAgentPageAdoptionTarget(snapshot,dependencies),operation:hasOfficial?'page_regenerate':'page_generate'};
  }

  public async commitPageAdoption(
    scope: AgentArtifactScope,
    input: {
      artifactId: string;
      expectedRevision: number;
      expectedTargetRevision: string;
      idempotencyKey: string;
    },
    client: DatabaseClient,
  ): Promise<AgentPageAdoptionResult> {
    const artifact = await this.findScoped(scope,input.artifactId,client,true);
    if (artifact.targetType !== 'page' || artifact.targetId === null) {
      throw new ValidationError('Page candidate has no page target');
    }
    const work = new PostgresAgentWorkRepository(client);
    const before = await work.snapshot(scope,'page',artifact.targetId,true);
    const dependencies=await this.readPageAdoptionDependencies(scope,before,client,true);
    if (artifact.status === 'adopted') {
      if (artifact.adoptionKey !== input.idempotencyKey) throw new ConflictError('Image candidate is already adopted');
      if (artifact.targetRevision !== input.expectedTargetRevision || artifact.revision !== input.expectedRevision + 1) {
        throw new ConflictError('Page adoption replay does not match the original request');
      }
      return { artifactBefore:artifact,artifactAfter:artifact,targetBefore:before,targetAfter:before,replayed:true };
    }
    if (artifact.status !== 'candidate' || artifact.revision !== input.expectedRevision
      || artifact.targetRevision !== input.expectedTargetRevision || artifact.uploadState !== 'ready' || artifact.s3Key === null
      || artifact.review === null) {
      throw new ConflictError('Image candidate is stale or already handled');
    }
    await work.requirePagesIdle(before);
    if (fingerprintAgentPageAdoptionTarget(before,dependencies) !== input.expectedTargetRevision) {
      throw new ConflictError('Page content changed; generate or review a new candidate');
    }
    const page = before.tables.pages?.[0];
    if (page === undefined) throw new NotFoundError('Page not found');
    const generationMode = pageGenerationMode(artifact.provenance.generation_mode)
      ?? pageGenerationMode(page.generation_mode);
    const officialImage = {
      ...artifact.provenance,
      s3_key:artifact.s3Key,
      cdn_url:nullableString(artifact.provenance.cdn_url),
      generation_mode:generationMode,
      generated_at:nullableString(artifact.provenance.generated_at) ?? artifact.createdAt.toISOString(),
    };
    const updated = await client.query(
      `UPDATE pages SET generated_image=$2::jsonb,status='generated',generation_mode=$3::text,
         updated_at=GREATEST(date_trunc('milliseconds',clock_timestamp()),
           date_trunc('milliseconds',pages.updated_at)+INTERVAL '1 millisecond')
       WHERE id=$1::uuid RETURNING id`,
      [artifact.targetId,JSON.stringify(officialImage),generationMode],
    );
    if ((updated.rowCount ?? 0) !== 1) throw new ConflictError('Page candidate target changed');
    const adopted = await this.markAdopted(scope,{
      artifactId:input.artifactId,expectedRevision:input.expectedRevision,
      expectedTargetRevision:input.expectedTargetRevision,idempotencyKey:input.idempotencyKey,
    },client);
    const after = await work.snapshot(scope,'page',artifact.targetId,true);
    return { artifactBefore:artifact,artifactAfter:adopted,targetBefore:before,targetAfter:after,replayed:false };
  }

  private async readPageAdoptionDependencies(
    scope:AgentArtifactScope,
    snapshot:AgentResourceSnapshot,
    client:DatabaseClient,
    lock:boolean,
  ):Promise<PageAdoptionDependencies>{
    const entityIds=new Set<string>();
    const stateIds=new Set<string>();
    for(const panel of snapshot.tables.panels??[]){
      for(const field of [panel.entities,panel.dialogue]){
        if(!Array.isArray(field))continue;
        for(const value of field){
          if(typeof value!=='object'||value===null||Array.isArray(value))continue;
          const entry=value as Record<string,unknown>;
          if(typeof entry.entity_id==='string')entityIds.add(entry.entity_id);
          if(field===panel.entities&&typeof entry.state_id==='string')stateIds.add(entry.state_id);
        }
      }
    }
    const assignedEntityIds=[...entityIds].sort();
    const assignedStateIds=[...stateIds].sort();
    if(assignedEntityIds.length===0){
      return{assignedEntityIds,assignedStateIds,entities:[],referenceSets:[],entityStates:[]};
    }
    const entityLock=lock?' FOR UPDATE OF entity':'';
    const referenceLock=lock?' FOR SHARE OF reference_set':'';
    const stateLock=lock?' FOR SHARE OF entity_state':'';
    const entities=await client.query<{data:Record<string,unknown>}>(
      `SELECT to_jsonb(entity)-'created_at'-'updated_at' AS data FROM entities entity
       WHERE entity.id=ANY($1::uuid[]) AND entity.work_id=$2::uuid ORDER BY entity.id${entityLock}`,
      [assignedEntityIds,scope.workId],
    );
    const referenceSets=await client.query<{data:Record<string,unknown>}>(
      `SELECT to_jsonb(reference_set)-'updated_at' AS data FROM reference_sets reference_set
       JOIN entities entity ON entity.id=reference_set.entity_id
       WHERE reference_set.entity_id=ANY($1::uuid[]) AND entity.work_id=$2::uuid ORDER BY reference_set.entity_id${referenceLock}`,
      [assignedEntityIds,scope.workId],
    );
    const entityStates=assignedStateIds.length===0?{rows:[] as Array<{data:Record<string,unknown>}>}:
      await client.query<{data:Record<string,unknown>}>(
        `SELECT to_jsonb(entity_state)-'created_at'-'updated_at' AS data FROM entity_states entity_state
         JOIN entities entity ON entity.id=entity_state.entity_id
         WHERE entity_state.id=ANY($1::uuid[]) AND entity_state.entity_id=ANY($2::uuid[])
           AND entity.work_id=$3::uuid ORDER BY entity_state.id${stateLock}`,
        [assignedStateIds,assignedEntityIds,scope.workId],
      );
    return{assignedEntityIds,assignedStateIds,entities:entities.rows.map((row)=>row.data),
      referenceSets:referenceSets.rows.map((row)=>row.data),entityStates:entityStates.rows.map((row)=>row.data)};
  }

  public async listByRun(scope: AgentArtifactScope, runId: string, client: DatabaseClient = this.client): Promise<AgentArtifactRecord[]> {
    await this.requireCurrentScope(scope, client);
    const result = await client.query<ArtifactRow>(
      `SELECT artifact.* FROM agent_image_artifacts artifact
       WHERE artifact.chat_id=$1::uuid AND artifact.work_id=$2::uuid AND artifact.organization_id IS NOT DISTINCT FROM $3::uuid
         AND artifact.run_id=$4::uuid AND artifact.upload_state='ready' ORDER BY artifact.created_at,artifact.id`,
      [scope.chatId,scope.workId,scope.organizationId,runId],
    );
    return result.rows.map(mapArtifact);
  }

  /** Internal job receipt lookup; callers must compare the run/step before exposing it. */
  public async findByGenerationJob(jobId: string, client: DatabaseClient = this.client): Promise<AgentArtifactRecord> {
    const result = await client.query<ArtifactRow>(
      `SELECT * FROM agent_image_artifacts WHERE generation_job_id=$1::uuid ORDER BY created_at,id LIMIT 1`,[jobId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Agent generation artifact not found');
    return mapArtifact(result.rows[0]);
  }

  public async findPendingForStep(
    scope:AgentArtifactScope&{runId:string;stepId:string},regenerationCount:number,client:DatabaseClient=this.client,
  ):Promise<AgentArtifactRecord|null>{
    await this.requireCurrentScope(scope,client);
    const result=await client.query<ArtifactRow>(`SELECT * FROM agent_image_artifacts
      WHERE chat_id=$1::uuid AND run_id=$2::uuid AND step_id=$3::uuid AND work_id=$4::uuid
        AND organization_id IS NOT DISTINCT FROM $5::uuid AND status='candidate' AND generation_job_id IS NULL
        AND regeneration_count=$6 ORDER BY created_at DESC,id DESC LIMIT 1`,
    [scope.chatId,scope.runId,scope.stepId,scope.workId,scope.organizationId,regenerationCount]);
    return result.rows[0]===undefined?null:mapArtifact(result.rows[0]);
  }

  public async findQuoteReceiptForArtifact(
    context:AgentArtifactScope&{runId:string;stepId:string},artifactId:string,client:DatabaseClient=this.client,
  ):Promise<AgentGenerationQuoteReceipt|null>{
    await this.requireCurrentScope(context,client);
    const result=await client.query<QuoteReceiptRow>(`SELECT receipt.*,quote.expires_at FROM agent_generation_quote_receipts receipt
      JOIN generation_quotes quote ON quote.id=receipt.quote_id
      WHERE receipt.artifact_id=$1::uuid AND receipt.run_id=$2::uuid AND receipt.step_id=$3::uuid
        AND receipt.actor_user_id=$4::uuid AND receipt.organization_id IS NOT DISTINCT FROM $5::uuid
        AND receipt.work_id=$6::uuid AND receipt.chat_id=$7::uuid ORDER BY receipt.created_at DESC LIMIT 1`,
    [artifactId,context.runId,context.stepId,context.actorUserId,context.organizationId,context.workId,context.chatId]);
    return result.rows[0]===undefined?null:mapQuoteReceipt(result.rows[0]);
  }

  /** Related-chat lookup is work-scoped and re-checks current membership. */
  public async listByIds(scope: AgentArtifactWorkScope, ids: string[], client: DatabaseClient = this.client): Promise<AgentArtifactRecord[]> {
    if (ids.length > 512) throw new ValidationError('Too many image artifacts were requested');
    await this.requireCurrentWork(scope, client);
    if (ids.length === 0) return [];
    const result = await client.query<ArtifactRow>(
      `SELECT artifact.* FROM agent_image_artifacts artifact
       JOIN agent_chats chat ON chat.id=artifact.chat_id AND chat.work_id=artifact.work_id AND chat.retired_at IS NULL
       WHERE artifact.id=ANY($1::uuid[]) AND artifact.work_id=$2::uuid
         AND artifact.organization_id IS NOT DISTINCT FROM $3::uuid AND artifact.upload_state='ready'
       ORDER BY artifact.created_at,artifact.id`,
      [ids,scope.workId,scope.organizationId],
    );
    return result.rows.map(mapArtifact);
  }

  public async markAdopted(scope: AgentArtifactScope, input: {
    artifactId: string; expectedRevision: number; expectedTargetRevision: string; idempotencyKey: string;
  }, bound?: DatabaseClient): Promise<AgentArtifactRecord> {
    const work = async (client: DatabaseClient): Promise<AgentArtifactRecord> => {
      const current = await this.findScoped(scope,input.artifactId,client);
      if (current.status === 'adopted') {
        if (current.adoptionKey === input.idempotencyKey) return current;
        throw new ConflictError('Image candidate is already adopted');
      }
      if (current.status !== 'candidate' || current.revision !== input.expectedRevision
        || current.targetRevision !== input.expectedTargetRevision || current.uploadState !== 'ready' || current.s3Key === null
        || current.review === null) {
        throw new ConflictError('Image candidate is stale or already handled');
      }
      const result = await client.query<ArtifactRow>(
        `UPDATE agent_image_artifacts SET status='adopted',adoption_key=$2::uuid,adopted_at=NOW(),revision=revision+1,updated_at=NOW()
         WHERE id=$1::uuid AND status='candidate' AND revision=$3 AND target_revision=$4 AND review IS NOT NULL RETURNING *`,
        [input.artifactId,input.idempotencyKey,input.expectedRevision,input.expectedTargetRevision],
      );
      if (result.rows[0] === undefined) throw new ConflictError('Image candidate changed; review it again');
      return mapArtifact(result.rows[0]);
    };
    return bound === undefined ? this.client.transaction(work) : work(bound);
  }

  public async markUploadedReferenceAdopted(scope: AgentArtifactScope, input: {
    artifactId:string;entityId:string;expectedRevision:number;expectedTargetRevision:string;idempotencyKey:string;
  },client:DatabaseClient):Promise<AgentArtifactRecord>{
    const current=await this.findScoped(scope,input.artifactId,client,true);
    if(current.kind==='reference'&&current.status==='available'&&current.targetType==='entity'){
      if(current.targetId===input.entityId&&current.targetRevision===input.expectedTargetRevision
        && current.revision===input.expectedRevision+1)return current;
      throw new ConflictError('Uploaded reference is already bound');
    }
    if(current.kind!=='reference'||current.status!=='available'||current.targetType!==null||current.targetId!==null
      ||current.revision!==input.expectedRevision||current.uploadState!=='ready'||current.s3Key===null
      ||current.sizeBytes<=0||current.sizeBytes>5*1024*1024){
      throw new ConflictError('Uploaded reference is stale or unavailable');
    }
    const result=await client.query<ArtifactRow>(
      `UPDATE agent_image_artifacts SET target_type='entity',target_id=$2::uuid,target_revision=$3,
         revision=revision+1,updated_at=NOW()
       WHERE id=$1::uuid AND kind='reference' AND status='available' AND target_type IS NULL AND target_id IS NULL
         AND revision=$4 AND upload_state='ready' AND size_bytes>0 AND size_bytes<=$5 RETURNING *`,
      [input.artifactId,input.entityId,input.expectedTargetRevision,input.expectedRevision,5*1024*1024],
    );
    if(result.rows[0]===undefined)throw new ConflictError('Uploaded reference changed; review it again');
    return mapArtifact(result.rows[0]);
  }

  public async setReview(scope: AgentArtifactScope, id: string, review: AgentArtifactReview, client: DatabaseClient = this.client): Promise<AgentArtifactRecord> {
    await this.requireCurrentScope(scope, client);
    const result = await client.query<ArtifactRow>(
      `UPDATE agent_image_artifacts SET review=$5::jsonb,updated_at=NOW()
       WHERE id=$1::uuid AND chat_id=$2::uuid AND work_id=$3::uuid
         AND organization_id IS NOT DISTINCT FROM $4::uuid AND upload_state='ready' AND owner_user_id IS NOT NULL
       RETURNING *`,
      [id,scope.chatId,scope.workId,scope.organizationId,JSON.stringify(review)],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Agent image artifact not found');
    return mapArtifact(result.rows[0]);
  }

  public async saveQuoteReceipt(context: AgentArtifactScope & { runId: string; stepId: string }, input: {
    quoteId: string; quoteToken: string; artifactId: string; amountCredits: number; inputRevision: string; imageModel: string | null;
  }): Promise<void> {
    await this.client.transaction(async (client) => {
      const artifact = await this.findScoped(context,input.artifactId,client);
      if (artifact.runId !== context.runId || artifact.stepId !== context.stepId) {
        throw new ConflictError('Generation quote does not match its image candidate');
      }
      const result = await client.query(
        `INSERT INTO agent_generation_quote_receipts(
          quote_id,run_id,step_id,artifact_id,actor_user_id,organization_id,work_id,chat_id,quote_token,amount_credits,input_revision,image_model
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT(quote_id) DO UPDATE SET quote_id=EXCLUDED.quote_id
         RETURNING run_id,step_id,artifact_id,actor_user_id,organization_id,work_id,chat_id,quote_token,amount_credits,input_revision,image_model`,
        [input.quoteId,context.runId,context.stepId,input.artifactId,context.actorUserId,context.organizationId,context.workId,context.chatId,
          input.quoteToken,input.amountCredits,input.inputRevision,input.imageModel],
      );
      const row = result.rows[0] as Record<string, unknown> | undefined;
      if (row === undefined || row.run_id !== context.runId || row.step_id !== context.stepId || row.artifact_id !== input.artifactId
        || row.actor_user_id !== context.actorUserId || row.organization_id !== context.organizationId || row.work_id !== context.workId || row.chat_id !== context.chatId
        || row.quote_token !== input.quoteToken || row.amount_credits !== input.amountCredits || row.input_revision !== input.inputRevision
        || row.image_model !== input.imageModel) {
        throw new ConflictError('Generation quote receipt was already bound to another request');
      }
      const bound = await client.query(
        `UPDATE agent_image_artifacts SET generation_input_revision=$2,updated_at=NOW()
         WHERE id=$1::uuid AND (generation_input_revision IS NULL OR generation_input_revision=$2) RETURNING id`,
        [input.artifactId,input.inputRevision],
      );
      if (bound.rows[0] === undefined) throw new ConflictError('Image candidate is already bound to different generation inputs');
    });
  }

  public async findQuoteReceipt(context: AgentArtifactScope & { runId: string; stepId: string }, quoteId: string): Promise<AgentGenerationQuoteReceipt> {
    await this.requireCurrentScope(context,this.client);
    const result = await this.client.query<QuoteReceiptRow>(
      `SELECT receipt.quote_id,receipt.quote_token,receipt.artifact_id,receipt.request_key,receipt.accepted_job_id,
         receipt.amount_credits,receipt.input_revision,receipt.image_model,quote.expires_at
       FROM agent_generation_quote_receipts receipt JOIN generation_quotes quote ON quote.id=receipt.quote_id
       WHERE receipt.quote_id=$1::uuid AND receipt.run_id=$2::uuid AND receipt.step_id=$3::uuid
         AND receipt.actor_user_id=$4::uuid AND receipt.organization_id IS NOT DISTINCT FROM $5::uuid
         AND receipt.work_id=$6::uuid AND receipt.chat_id=$7::uuid`,
      [quoteId,context.runId,context.stepId,context.actorUserId,context.organizationId,context.workId,context.chatId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Approved generation quote is unavailable');
    return mapQuoteReceipt(result.rows[0]);
  }

  public async bindAcceptedGeneration(context: AgentArtifactScope & { runId: string; stepId: string }, input: {
    quoteId: string; requestKey: string; artifactId: string; jobId: string;
  }): Promise<void> {
    await this.client.transaction(async (client) => {
      await this.findScoped(context,input.artifactId,client);
      const receipt = await client.query<QuoteReceiptRow>(
        `UPDATE agent_generation_quote_receipts SET request_key=$2::uuid,accepted_job_id=$3::uuid,accepted_at=NOW()
         WHERE quote_id=$1::uuid AND artifact_id=$4::uuid AND run_id=$5::uuid AND step_id=$6::uuid
           AND actor_user_id=$7::uuid AND organization_id IS NOT DISTINCT FROM $8::uuid
           AND (accepted_job_id IS NULL OR (accepted_job_id=$3::uuid AND request_key=$2::uuid)) RETURNING *`,
        [input.quoteId,input.requestKey,input.jobId,input.artifactId,context.runId,context.stepId,context.actorUserId,context.organizationId],
      );
      if (receipt.rows[0] === undefined) throw new ConflictError('Generation receipt changed while accepting the quote');
      const artifact = await client.query(
        `UPDATE agent_image_artifacts SET generation_job_id=$2::uuid,updated_at=NOW()
         WHERE id=$1::uuid AND (generation_job_id IS NULL OR generation_job_id=$2::uuid) RETURNING id`,
        [input.artifactId,input.jobId],
      );
      if (artifact.rows[0] === undefined) throw new ConflictError('Image candidate is already bound to another generation');
    });
  }

  private async requireCurrentScope(scope: AgentArtifactScope, client: DatabaseClient, lock=false): Promise<void> {
    const result = await client.query(
      `SELECT chat.id FROM agent_chats chat JOIN works work ON work.id=chat.work_id
       JOIN users actor ON actor.id=$3::uuid
       WHERE chat.id=$1::uuid AND chat.work_id=$2::uuid AND chat.retired_at IS NULL
         AND work.deletion_started_at IS NULL
         AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
         AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
         AND (
           ($4::uuid IS NULL AND work.organization_id IS NULL AND work.user_id=$3::uuid)
           OR ($4::uuid IS NOT NULL AND work.organization_id=$4::uuid
             AND EXISTS(SELECT 1 FROM organizations organization WHERE organization.id=$4::uuid AND organization.status IN ('active','trialing'))
             AND EXISTS(SELECT 1 FROM organization_members member WHERE member.organization_id=$4::uuid
               AND member.user_id=$3::uuid AND member.status='active' AND member.role IN ('owner','admin','editor')))
         ) ${lock?'FOR SHARE OF work,actor':''}`,
      [scope.chatId,scope.workId,scope.actorUserId,scope.organizationId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Agent chat not found');
    if (lock) {
      const chat = await client.query(
        `SELECT id FROM agent_chats
         WHERE id=$1::uuid AND work_id=$2::uuid AND retired_at IS NULL FOR SHARE`,
        [scope.chatId,scope.workId],
      );
      if (chat.rows[0] === undefined) throw new NotFoundError('Agent chat not found');
    }
  }

  /** Finalizes only a previously authorized durable upload intent. Deletion or
   * membership transitions must not strand its external storage operation. */
  private async lockUploadSettlementScope(scope: AgentArtifactScope, client: DatabaseClient): Promise<void> {
    const work = await client.query(
      `SELECT work.id FROM works work JOIN users actor ON actor.id=$2::uuid
       WHERE work.id=$1::uuid AND (
         ($3::uuid IS NULL AND work.organization_id IS NULL AND work.user_id=$2::uuid)
         OR ($3::uuid IS NOT NULL AND work.organization_id=$3::uuid)
       ) FOR SHARE OF work,actor`,
      [scope.workId,scope.actorUserId,scope.organizationId],
    );
    if (work.rows[0] === undefined) throw new NotFoundError('Agent chat not found');
    const chat = await client.query(
      `SELECT id FROM agent_chats
       WHERE id=$1::uuid AND work_id=$2::uuid AND retired_at IS NULL FOR SHARE`,
      [scope.chatId,scope.workId],
    );
    if (chat.rows[0] === undefined) throw new NotFoundError('Agent chat not found');
  }

  private async requireCurrentWork(scope: AgentArtifactWorkScope, client: DatabaseClient): Promise<void> {
    const result = await client.query(
      `SELECT work.id FROM works work JOIN users actor ON actor.id=$2::uuid
       WHERE work.id=$1::uuid AND work.deletion_started_at IS NULL
         AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
         AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
         AND (
           ($3::uuid IS NULL AND work.organization_id IS NULL AND work.user_id=$2::uuid)
           OR ($3::uuid IS NOT NULL AND work.organization_id=$3::uuid
             AND EXISTS(SELECT 1 FROM organizations organization WHERE organization.id=$3::uuid AND organization.status IN ('active','trialing'))
             AND EXISTS(SELECT 1 FROM organization_members member WHERE member.organization_id=$3::uuid
               AND member.user_id=$2::uuid AND member.status='active' AND member.role IN ('owner','admin','editor')))
         )`,
      [scope.workId,scope.actorUserId,scope.organizationId],
    );
    if (result.rows[0] === undefined) throw new NotFoundError('Work not found');
  }
}

function expectedUploadKeys(row:ArtifactRow):{s3Key:string;thumbnailS3Key:string}{
  const extension=row.mime_type==='image/jpeg'?'jpeg':row.mime_type==='image/png'?'png':'webp';
  const prefix=`saved/${row.owner_user_id}/agent/${row.work_id}/${row.id}`;
  return{s3Key:`${prefix}/reference.${extension}`,thumbnailS3Key:`${prefix}/thumbnail.webp`};
}

function mapArtifact(row: ArtifactRow): AgentArtifactRecord {
  return {
    id:row.id,chatId:row.chat_id,runId:row.run_id,stepId:row.step_id,generationJobId:row.generation_job_id,
    actorUserId:row.owner_user_id,organizationId:row.organization_id,workId:row.work_id,kind:row.kind,status:row.status,purpose:row.purpose,
    revision:row.revision,targetType:row.target_type,targetId:row.target_id,targetRevision:row.target_revision,generationInputRevision:row.generation_input_revision,
    sourceArtifactIds:stringArray(row.source_artifact_ids),regenerationCount:row.regeneration_count,provenance:record(row.provenance),review:review(row.review),
    s3Key:row.s3_key,thumbnailS3Key:row.thumbnail_s3_key,mimeType:row.mime_type,sizeBytes:row.size_bytes,uploadState:row.upload_state,
    clientRequestId:row.client_request_id,contentSha256:row.content_sha256,adoptionKey:row.adoption_key,createdAt:row.created_at,retainedUntil:row.retained_until,
  };
}

function mapQuoteReceipt(row: QuoteReceiptRow): AgentGenerationQuoteReceipt {
  return { quoteId:row.quote_id,quoteToken:row.quote_token,artifactId:row.artifact_id,requestKey:row.request_key,
    acceptedJobId:row.accepted_job_id,amountCredits:row.amount_credits,inputRevision:row.input_revision,imageModel:row.image_model,
    expiresAt:row.expires_at };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? value : [];
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function artifactIngestTrust(value: unknown): AgentArtifactIngestTrust {
  return record(value).ingest_trust === 'trusted_saved' ? 'trusted_saved' : 'user_upload';
}
function review(value: unknown): AgentArtifactReview | null {
  const parsed = record(value);
  return typeof parsed.passed === 'boolean' && Array.isArray(parsed.issues) && parsed.issues.every((entry) => typeof entry === 'string')
    ? { passed:parsed.passed,issues:parsed.issues } : null;
}

/**
 * Adoption must notice every manual content or official-image change while
 * ignoring only fields advanced by the candidate generation lifecycle itself.
 */
export function fingerprintAgentPageAdoptionTarget(
  snapshot: AgentResourceSnapshot,
  dependencies?:PageAdoptionDependencies,
): string {
  if (snapshot.kind !== 'page') throw new ValidationError('Page adoption revision requires a page snapshot');
  const tables = Object.fromEntries(Object.entries(snapshot.tables).map(([table,rows]) => [table,
    rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => {
      if (key === 'created_at' || key === 'updated_at') return false;
      return table !== 'pages' || (key !== 'status' && key !== 'generation_mode');
    }))),
  ]));
  const page={kind:snapshot.kind,id:snapshot.id,workId:snapshot.workId,tables};
  return canonicalHash(dependencies===undefined?page:{page,dependencies});
}

function pageGenerationMode(value: unknown): 'standard' | 'thinking' | null {
  return value === 'standard' || value === 'thinking' ? value : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
