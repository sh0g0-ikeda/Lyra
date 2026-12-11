import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import { NotFoundError, ValidationError } from '../domain/errors/index.js';
import type { AgentCommand } from '../domain/agent/AgentCommand.js';
import type { AgentActorScope, AgentChatRecord } from '../services/agent/AgentRepository.js';
import type {
  AgentGenerationBaseRevision, AgentProposalScopePort, AgentSettingsRevisionPort,
} from '../services/agent/AgentProposalService.js';
import type { AgentGenerationReferenceCountPort } from '../services/agent/AgentGenerationPricingService.js';
import { targetType as commandTargetType } from '../services/agent/AgentProposalService.js';
import { PostgresAgentWorkRepository, snapshotRevision, type AgentResourceSnapshot, type AgentWorkScope } from './AgentWorkRepository.js';
import { PostgresAgentRepository } from './AgentRepository.js';
import { PostgresAgentHumanActionRepository, referenceFingerprint } from './AgentHumanActionRepository.js';
import { AgentGenerationAdmissionRepository } from './AgentGenerationAdmissionRepository.js';
import { bindTransaction } from './TransactionBoundDatabase.js';
import { PostgresPageRepository } from './PageRepository.js';
import { PostgresPanelRepository } from './PanelRepository.js';
import { PostgresEntityRepository } from './EntityRepository.js';
import { PostgresCompositionGalleryRepository } from './CompositionGalleryRepository.js';
import { PromptBuilder } from '../services/page/PromptBuilder.js';
import type { RepositorySchemaProfile } from './RepositorySchemaProfile.js';

/** Reads scope and price inputs from authorized current state. Pending references
 * only contribute their explicit proposal targets, never a guessed image URL. */
export class AgentProposalContextRepository implements AgentProposalScopePort, AgentSettingsRevisionPort, AgentGenerationReferenceCountPort {
  public constructor(private readonly database: DatabaseClient & TransactionRunner, private readonly profile: RepositorySchemaProfile = 'canonical') {}

  public async read(client: DatabaseClient, input: AgentActorScope & {chatId:string}): Promise<{settingsVersion:number;maxSelfRegenerations:number}|null> {
    const chat = await new PostgresAgentRepository(bindTransaction(client)).findChat(input);
    return chat === null ? null : {settingsVersion:chat.settingsVersion,maxSelfRegenerations:chat.maxSelfRegenerations};
  }

  public async isOutsideScope(input: {scope:AgentWorkScope;chat:AgentChatRecord;command:AgentCommand}): Promise<boolean> {
    await new PostgresAgentWorkRepository(this.database).requireWork(input.scope);
    const selected=input.chat.scope;
    if (input.command.operation === 'update_settings') return input.command.target_id !== input.chat.id;
    if (selected.type === 'work') return false;
    const command=input.command;
    if (command.operation === 'execute_work_action'
      && ['show_saved_image', 'show_page_image', 'show_entity_images', 'get_generation_batch_status', 'list_work_deletions', 'get_work_deletion_status'].includes(command.payload.action)) return false;
    const targetKind = commandTargetType(command);
    if (targetKind === 'work' || targetKind === 'entity' || command.operation === 'autofill_episode_characters') return true;
    if (targetKind === 'chapter') return selected.type !== 'chapter' || selected.id !== command.target_id;
    if (command.operation === 'execute_work_action' && command.payload.action === 'move_episode') return true;
    let episodeId:string;
    if (targetKind === 'episode') episodeId=command.target_id;
    else {
      const pageId=command.operation === 'update_panel' ? await new PostgresAgentWorkRepository(this.database).panelPageId(input.scope,command.target_id) : command.target_id;
      const page=(await this.database.query<{episode_id:string}>('SELECT p.episode_id FROM pages p JOIN episodes e ON e.id=p.episode_id JOIN chapters c ON c.id=e.chapter_id WHERE p.id=$1::uuid AND c.work_id=$2::uuid',[pageId,input.scope.workId])).rows[0];
      if (page === undefined) throw new NotFoundError('Agent page target not found');
      episodeId=page.episode_id;
    }
    const episode=(await this.database.query<{chapter_id:string}>('SELECT e.chapter_id FROM episodes e JOIN chapters c ON c.id=e.chapter_id WHERE e.id=$1::uuid AND c.work_id=$2::uuid',[episodeId,input.scope.workId])).rows[0];
    if (episode === undefined) throw new NotFoundError('Agent episode target not found');
    return selected.type === 'episode' ? episodeId !== selected.id : episode.chapter_id !== selected.id;
  }

  public async readGenerationBase(input: {
    scope: AgentWorkScope;
    command: Extract<AgentCommand, {operation:'generate_page'|'generate_reference'}>;
    resolvedTargetId?: string;
    client?:DatabaseClient;
  }): Promise<AgentGenerationBaseRevision> {
    const database=input.client===undefined?this.database:bindTransaction(input.client);
    const works=new PostgresAgentWorkRepository(database);
    let target:AgentResourceSnapshot;
    let entityIds:string[];
    if(input.command.operation==='generate_page'){
      target=await works.snapshot(input.scope,'page',input.command.target_id);
      entityIds=assignedEntityIds(target);
    }else if(input.command.payload.created_by_item!==undefined && input.resolvedTargetId===undefined){
      target=await works.snapshot(input.scope,'work',input.command.target_id);
      entityIds=[];
    }else{
      const entityId=input.resolvedTargetId??input.command.target_id;
      target=await works.snapshot(input.scope,'entity',entityId);
      entityIds=[entityId];
    }
    const entities:AgentGenerationBaseRevision['entities']=[];
    for(const entityId of entityIds.sort()){
      const entity=await works.snapshot(input.scope,'entity',entityId);
      const reference=await new PostgresAgentHumanActionRepository().readReference(
        database,input.scope,input.scope.workId,entityId,
      );
      entities.push({entityId,entityRevision:snapshotRevision(entity),referenceFingerprint:referenceFingerprint(reference.referenceSet),
        referenceTargetRevision:reference.revision});
    }
    return{targetRevision:snapshotRevision(target),entities};
  }

  public async dependencyReferenceRevisions(input:{
    scope:AgentWorkScope;runId:string;stepIds:string[];
  }):Promise<Record<string,{targetRevision:string;fingerprint:string}>>{
    await new PostgresAgentWorkRepository(this.database).requireWork(input.scope);
    if(input.stepIds.length===0)return{};
    const result=await this.database.query<{resource_id:string;after_revision:string;after_fingerprint:string}>(
      `SELECT changes.resource_id,changes.after_revision,changes.after_fingerprint FROM agent_change_items changes
       JOIN agent_run_steps steps ON steps.id=changes.step_id JOIN agent_runs runs ON runs.id=steps.run_id
       JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL
       WHERE runs.id=$1::uuid AND chats.work_id=$2::uuid AND steps.id=ANY($3::uuid[])
         AND steps.operation='generate_reference' AND changes.resource_type='entity' AND changes.undo_status='available'
       ORDER BY steps.ordinal,changes.ordinal`,[input.runId,input.scope.workId,input.stepIds]);
    return Object.fromEntries(result.rows.map((row)=>[row.resource_id,{
      targetRevision:row.after_revision,fingerprint:row.after_fingerprint,
    }]));
  }

  public async count(input: {scope:AgentWorkScope;command:Extract<AgentCommand,{operation:'generate_page'|'generate_reference'}>;baseRevision:string;dependencies?:Array<{id:string;command:AgentCommand}>}): Promise<number> {
    await new PostgresAgentWorkRepository(this.database).requireWork(input.scope);
    const explicit=await new AgentGenerationAdmissionRepository(this.database).readInputs(this.database,input.scope,
      {instructions:input.command.payload.instructions,sourceArtifactIds:input.command.payload.source_artifact_ids});
    if (input.command.operation === 'generate_reference') return explicit.references.length;
    const pageRepository=new PostgresPageRepository(this.database,this.profile);
    const page=await pageRepository.findGenerationContextByIdAndUserId(input.command.target_id,input.scope.actorUserId,input.scope.organizationId);
    if (page === null || page.workId !== input.scope.workId) throw new NotFoundError('Agent generation page not found');
    const prompt=await new PromptBuilder(pageRepository,new PostgresPanelRepository(this.database,this.profile),
      new PostgresEntityRepository(this.database,this.profile),new PostgresCompositionGalleryRepository(this.database)).buildPagePrompt({
      userId:input.scope.actorUserId,organizationId:input.scope.organizationId,pageId:input.command.target_id,
      generationMode:'standard',requestKind:page.generatedImage === null ? 'initial' : 'regenerate',renderStyle:input.command.payload.render_style,
    });
    const replaced=new Set(explicit.references.flatMap((reference) => reference.subject_entity_id === null ? [] : [reference.subject_entity_id]));
    const keys=new Set(explicit.references.map((reference) => reference.s3_key));
    for (const id of input.command.payload.source_candidate_items) {
      const dependency=input.dependencies?.find((candidate) => candidate.id === id)?.command;
      if (dependency?.operation !== 'generate_reference') throw new ValidationError('Generation reference dependency is unavailable');
      if (dependency.payload.created_by_item === undefined) replaced.add(dependency.target_id);
    }
    return (prompt.inputSnapshot.references ?? []).filter((reference) => !replaced.has(reference.entityId) && !keys.has(reference.s3Key)).length
      + explicit.references.length + input.command.payload.source_candidate_items.length;
  }
}

function assignedEntityIds(snapshot:AgentResourceSnapshot):string[]{
  const ids=new Set<string>();
  for(const panel of snapshot.tables.panels??[]){
    for(const field of [panel.entities,panel.dialogue]){
      if(!Array.isArray(field))continue;
      for(const value of field){
        if(typeof value==='object'&&value!==null&&!Array.isArray(value)){
          const id=(value as Record<string,unknown>).entity_id;
          if(typeof id==='string')ids.add(id);
        }
      }
    }
  }
  return[...ids];
}
