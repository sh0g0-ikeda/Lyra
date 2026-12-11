import { z } from 'zod';
import { ValidationError } from '../errors/index.js';
import { createEntityBodySchema, updateEntityBodySchema } from '../../lib/validators/entity.schema.js';
import { updatePanelBodySchema } from '../../lib/validators/panel.schema.js';
import { updatePageSettingsBodySchema } from '../../lib/validators/page.schema.js';
import { replacePanelFramesBodySchema } from '../../lib/validators/panelFrame.schema.js';
import { applyPageLayoutTemplateBodySchema } from '../../lib/validators/page.schema.js';
import { createBalloonBodySchema, updateBalloonBodySchema } from '../../lib/validators/balloon.schema.js';
import { replacePanelEntityAssignmentsBodySchema } from '../../lib/validators/panelEntityAssignment.schema.js';
import { createEntityStateBodySchema, createSceneBodySchema, updateEntityStateBodySchema, updateSceneBodySchema } from '../../lib/validators/scene.schema.js';
import { createEpisodeExportBodySchema } from '../../lib/validators/episodeExport.schema.js';
import { createChapterBodySchema, createEpisodeBodySchema, moveEpisodeBodySchema, moveStoryItemBodySchema,
  updateChapterBodySchema, updateEpisodeV2BodySchema, updateWorkBodySchema } from '../../lib/validators/story.schema.js';
import { AGENT_MAX_SELF_REGENERATIONS, agentOperationSchema } from '../../../packages/api-contract/src/workAgent.js';
import {
  generationBatchKindSchema,
  generationBatchRenderStyleSchema,
} from '../../../packages/api-contract/src/generationBatch.js';
import { canonicalJson } from './AgentPolicy.js';
import { orihimeStorySetupSchema } from './OrihimeStorySetup.js';

const id = z.string().uuid();
const sourceImages = z.array(id).max(4).default([]);
const noStructureChange = (value: { order?: number }): boolean => value.order === undefined;
const storyPayload = z.discriminatedUnion('layer', [
  z.object({ layer: z.literal('work'), fields: updateWorkBodySchema }).strict(),
  z.object({ layer: z.literal('chapter'), fields: updateChapterBodySchema.refine(noStructureChange, 'Chapter restructuring is unavailable') }).strict(),
  z.object({ layer: z.literal('episode'), fields: updateEpisodeV2BodySchema.refine(noStructureChange, 'Episode restructuring is unavailable'),
    story_setup: orihimeStorySetupSchema.optional() }).strict(),
]);
const pageStructure = z.discriminatedUnion('type', [
  z.object({ type: z.literal('append'), panel_count: z.number().int().min(1).max(8) }).strict(),
  z.object({ type: z.literal('insert_after'), page_id: id, panel_count: z.number().int().min(1).max(8) }).strict(),
  z.object({ type: z.literal('delete'), page_id: id }).strict(),
  z.object({ type: z.literal('reorder'), page_ids: z.array(id).min(1).max(1000) }).strict()
    .refine((value) => new Set(value.page_ids).size === value.page_ids.length, 'Duplicate page ID'),
]);
const panelStructure = z.discriminatedUnion('type', [
  z.object({ type: z.literal('append') }).strict(),
  z.object({ type: z.literal('insert_after'), panel_id: id }).strict(),
  z.object({ type: z.literal('delete'), panel_id: id }).strict(),
  z.object({ type: z.literal('reorder'), panel_ids: z.array(id).min(1).max(8) }).strict()
    .refine((value) => new Set(value.panel_ids).size === value.panel_ids.length, 'Duplicate panel ID'),
]);
const language = z.enum(['ja', 'en']).default('ja');
const referenceId = z.string().trim().min(1).max(200);
const referencePrimary = z.discriminatedUnion('source', [
  z.object({ source: z.literal('attachment') }).strict(),
  z.object({ source: z.literal('existing'), ref_id: referenceId }).strict(),
]);
const generationBatchQuoteInput = z.object({
  kind: generationBatchKindSchema,
  episode_id: id.optional(),
  selection: z.literal('missing_only'),
  render_style: generationBatchRenderStyleSchema,
}).strict().superRefine((value, context) => {
  if ((value.kind === 'pages') !== (value.episode_id !== undefined)) {
    context.addIssue({ code: 'custom', path: ['episode_id'],
      message: 'Page batches require episode_id and character batches must omit it' });
  }
});
const episodeStoryAutofill = z.object({
  language,
  production_notes_version: z.literal('v1').optional(),
  state_autofill_enabled: z.boolean().optional(),
  state_autofill_version: z.literal('v1').optional(),
  state_assignment_policy: z.enum(['preserve_existing', 'overwrite_existing']).optional(),
}).strict().superRefine((value, context) => {
  const versioned = value.state_autofill_version !== undefined || value.state_assignment_policy !== undefined;
  if (versioned && (value.state_autofill_version !== 'v1' || value.state_assignment_policy === undefined)) {
    context.addIssue({ code: 'custom', message: 'State autofill version and policy must be paired' });
  }
  if (value.state_autofill_enabled !== undefined && versioned) {
    context.addIssue({ code: 'custom', message: 'State autofill enabled cannot be combined with versioned policy' });
  }
});
const workAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create_chapter'), input: createChapterBodySchema }).strict(),
  z.object({ action: z.literal('delete_chapter') }).strict(),
  z.object({ action: z.literal('move_chapter'), input: moveStoryItemBodySchema }).strict(),
  z.object({ action: z.literal('create_episode'), input: createEpisodeBodySchema }).strict(),
  z.object({ action: z.literal('delete_episode') }).strict(),
  z.object({ action: z.literal('move_episode'), input: moveEpisodeBodySchema }).strict(),
  z.object({ action: z.literal('delete_entity') }).strict(),
  z.object({ action: z.literal('create_entity_state'), input: createEntityStateBodySchema }).strict(),
  z.object({ action: z.literal('update_entity_state'), state_id: id, input: updateEntityStateBodySchema }).strict(),
  z.object({ action: z.literal('create_scene'), input: createSceneBodySchema }).strict(),
  z.object({ action: z.literal('update_scene'), scene_id: id, input: updateSceneBodySchema }).strict(),
  z.object({ action: z.literal('delete_scene'), scene_id: id }).strict(),
  z.object({ action: z.literal('replace_panel_entities'), panel_id: id, input: replacePanelEntityAssignmentsBodySchema }).strict(),
  z.object({ action: z.literal('apply_page_layout_template'), input: applyPageLayoutTemplateBodySchema }).strict(),
  z.object({ action: z.literal('create_balloon'), input: createBalloonBodySchema }).strict(),
  z.object({ action: z.literal('update_balloon'), balloon_id: id, input: updateBalloonBodySchema }).strict(),
  z.object({ action: z.literal('delete_balloon'), balloon_id: id }).strict(),
  z.object({ action: z.literal('auto_balloons') }).strict(),
  z.object({ action: z.literal('confirm_page') }).strict(),
  z.object({ action: z.literal('reopen_page') }).strict(),
  z.object({ action: z.literal('cancel_job'), job_id: id }).strict(),
  z.object({ action: z.literal('hide_job'), job_id: id }).strict(),
  z.object({ action: z.literal('retry_job'), job_id: id }).strict(),
  z.object({ action: z.literal('export_episode'), input: createEpisodeExportBodySchema }).strict(),
  z.object({ action: z.literal('export_page') }).strict(),
  z.object({ action: z.literal('show_saved_image'), artifact_id: id }).strict(),
  z.object({ action: z.literal('show_page_image') }).strict(),
  z.object({ action: z.literal('show_entity_images') }).strict(),
  z.object({ action: z.literal('delete_entity_reference'), ref_id: referenceId }).strict(),
  z.object({ action: z.literal('select_primary_entity_reference'), ref_id: referenceId }).strict(),
  z.object({ action: z.literal('analyze_reference_attachment'), artifact_id: id }).strict(),
  z.object({ action: z.literal('confirm_reference_attachment'), artifact_id: id,
    artifact_revision: z.number().int().min(0), keep_ref_ids: z.array(referenceId).max(3).default([]),
    primary: referencePrimary, prompt_supplement: z.string().max(2000).nullable().optional() }).strict(),
  z.object({ action: z.literal('apply_entity_appearance_review'), field: z.string().trim().min(1).max(100),
    value: z.union([z.string().trim().min(1).max(500),
      z.array(z.string().trim().min(1).max(100)).min(1).max(12)]) }).strict(),
  z.object({ action: z.literal('generate_entity_state_reference'), state_id: id }).strict(),
  z.object({ action: z.literal('confirm_entity_state_reference'), state_id: id, job_id: id }).strict(),
  z.object({ action: z.literal('suggest_episode_characters') }).strict(),
  z.object({ action: z.literal('estimate_episode_pages'), language }).strict(),
  z.object({ action: z.literal('improve_episode_draft'), instruction: z.string().trim().min(1).max(4000),
    language, include_production_notes: z.boolean().default(false) }).strict(),
  z.object({ action: z.literal('consult_story'), layer: z.enum(['work', 'chapter', 'episode']),
    instruction: z.string().trim().min(1).max(4000), language }).strict(),
  z.object({ action: z.literal('quote_generation_batch'), input: generationBatchQuoteInput }).strict(),
  z.object({ action: z.literal('accept_generation_batch'), batch_id: id }).strict(),
  z.object({ action: z.literal('resume_generation_batch'), batch_id: id }).strict(),
  z.object({ action: z.literal('cancel_generation_batch'), batch_id: id }).strict(),
  z.object({ action: z.literal('get_generation_batch_status'), batch_id: id }).strict(),
  z.object({ action: z.literal('delete_work') }).strict(),
  z.object({ action: z.literal('list_work_deletions') }).strict(),
  z.object({ action: z.literal('get_work_deletion_status'), deletion_id: id }).strict(),
]);
export const agentInternalOperationSchema = z.enum([
  'autofill_episode_characters',
  'generate_episode_page_skeleton',
  'autofill_episode_pages_from_story',
  'autofill_page_from_scenes',
  'execute_work_action',
]);
export const agentCommandSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('create_entity'), target_id: id, payload: createEntityBodySchema }).strict(),
  z.object({ operation: z.literal('update_entity'), target_id: id, payload: updateEntityBodySchema }).strict(),
  z.object({ operation: z.literal('update_story'), target_id: id, payload: storyPayload }).strict(),
  z.object({ operation: z.literal('update_panel'), target_id: id, payload: updatePanelBodySchema }).strict(),
  z.object({ operation: z.literal('update_page'), target_id: id, payload: updatePageSettingsBodySchema }).strict(),
  z.object({ operation: z.literal('update_layout'), target_id: id, payload: replacePanelFramesBodySchema }).strict(),
  z.object({ operation: z.literal('page_structure'), target_id: id, payload: pageStructure }).strict(),
  z.object({ operation: z.literal('panel_structure'), target_id: id, payload: panelStructure }).strict(),
  z.object({ operation: z.literal('generate_page'), target_id: id, payload: z.object({
    instructions: z.string().max(4000), source_artifact_ids: sourceImages,
    render_style: z.enum(['color', 'monochrome']).default('color'),
    source_candidate_items: z.array(id).max(32).default([]),
  }).strict() }).strict(),
  z.object({ operation: z.literal('generate_reference'), target_id: id, payload: z.object({
    instructions: z.string().max(4000), source_artifact_ids: sourceImages,
    created_by_item: id.optional(),
  }).strict() }).strict(),
  z.object({ operation: z.literal('update_settings'), target_id: id, payload: z.object({
    max_self_regenerations: z.number().int().min(0).max(AGENT_MAX_SELF_REGENERATIONS),
  }).strict() }).strict(),
  z.object({ operation: z.literal('autofill_episode_characters'), target_id: id, payload: z.object({
    include_appearance_review: z.boolean().default(true),
    story_setup: orihimeStorySetupSchema.optional(),
  }).strict() }).strict(),
  z.object({ operation: z.literal('generate_episode_page_skeleton'), target_id: id, payload: z.object({
    overwrite_existing: z.boolean(), preserve_generated_images: z.boolean().default(true),
    apply_production_notes: z.boolean().default(false), language,
  }).strict() }).strict(),
  z.object({ operation: z.literal('autofill_episode_pages_from_story'), target_id: id, payload: episodeStoryAutofill }).strict(),
  z.object({ operation: z.literal('autofill_page_from_scenes'), target_id: id, payload: z.object({ language }).strict() }).strict(),
  z.object({ operation: z.literal('execute_work_action'), target_id: id, payload: workAction }).strict(),
]);
export type AgentCommand = z.infer<typeof agentCommandSchema>;
export type AgentAutofillCommand = Extract<AgentCommand, { operation:
  'autofill_episode_characters' | 'generate_episode_page_skeleton'
  | 'autofill_episode_pages_from_story' | 'autofill_page_from_scenes' }>;
export type AgentWorkActionCommand = Extract<AgentCommand, { operation: 'execute_work_action' }>;
export type AgentActionCommand = AgentAutofillCommand | AgentWorkActionCommand;
export type AgentMutationCommand = Extract<AgentCommand, { operation:
  'create_entity' | 'update_entity' | 'update_story' | 'update_panel' | 'update_page'
  | 'update_layout' | 'page_structure' | 'panel_structure' }>;
export type AgentPresentationOperation = z.infer<typeof agentOperationSchema>;

export function agentWorkActionTargetKind(action: AgentWorkActionCommand['payload']['action']): 'work' | 'chapter' | 'episode' | 'entity' | 'page' {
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

/** Retrieve one real input contract on demand instead of guessing a UI action's
 * payload or sending every editor schema with every model request. Execution
 * still applies the full validator, including cross-field refinements. */
export function describeAgentToolInput(name: string): Record<string, unknown> {
  if (name === '' || name === 'execute_work_action') {
    return {
      operations: agentCommandSchema.options.map((option) => option.shape.operation.value),
      actions: workAction.options.map((option) => option.shape.action.value),
      instruction: 'Query one operation or action name for its complete command schema. Actions use operation=execute_work_action and payload={action,...the specified fields}. Read saved target IDs; never invent IDs.',
    };
  }
  const action = workAction.options.find((option) => option.shape.action.value === name);
  const operation = agentCommandSchema.options.find((option) => option.shape.operation.value === name);
  const schema: z.ZodType | undefined = action === undefined ? operation
    : z.object({ operation: z.literal('execute_work_action'), target_id: id, payload: action }).strict();
  if (schema === undefined) throw new ValidationError('Unknown agent tool');
  return {
    operation: action === undefined ? name : 'execute_work_action',
    ...(action === undefined ? {} : { action: name,
      target_kind: name === 'consult_story' ? 'the layer in payload' : agentWorkActionTargetKind(action.shape.action.value) }),
    command_schema: z.toJSONSchema(schema, { io: 'input' }),
    guidance: AGENT_EDIT_TOOL_GUIDE.split('\n').filter((line) => line.includes(name)).join('\n'),
  };
}

export function parseAgentCommand(input: unknown): AgentCommand {
  canonicalJson(input);
  const parsed = agentCommandSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError('Agent edit does not match a supported command');
  return parsed.data;
}

/** Public v1/DB rows retain their released operation category. Execution always
 * reparses the signed approved command and never dispatches from this category. */
export function agentPresentationOperation(command: AgentCommand): AgentPresentationOperation {
  switch (command.operation) {
    case 'autofill_episode_characters': return 'create_entity';
    case 'generate_episode_page_skeleton': return 'page_structure';
    case 'autofill_episode_pages_from_story':
    case 'autofill_page_from_scenes': return 'update_panel';
    case 'execute_work_action': return presentationForWorkAction(command.payload.action);
    default: return command.operation;
  }
}

/** Tool descriptions only: the executor still uses the full existing validation. */
export const AGENT_EDIT_TOOL_GUIDE = [
  'update_entity(target_id=entity): payload uses name/free_description/prompt_supplement/structured_fields/speech_profile; preserve sibling fields.',
  'create_entity(target_id=work): payload={entity_type:"character",name,free_description,structured_fields,speech_profile}.',
  'update_story(target_id=work/chapter/episode): payload={layer,fields}; existing snake_case story fields, no order/creation/deletion of chapters/episodes.',
  'update_panel(target_id=panel): payload uses situation_text,composition,dialogue,background_note,panel_notes,sfx_text; dialogue items include entity_id,text,type,position.',
  'update_page(target_id=page): payload uses dialogue_mode,page_dialogue_toggle,story_page_purpose,story_continuity_note,style_reference.',
  'update_layout(target_id=page): payload={frames:[{panel_id,vertices:[{x,y} x4],reading_order,border_style,border_width,border_color,z_index}]}; normalized 0..1 positions, one frame per panel.',
  'page_structure(target_id=episode): payload={type:append|insert_after|delete|reorder, panel_count?, page_id?, page_ids?}; insert/append use 1..8 panels.',
  'panel_structure(target_id=page): payload={type:append|insert_after|delete|reorder,panel_id?,panel_ids?}.',
  'generate_reference(target_id=entity): payload={instructions,source_artifact_ids,created_by_item?}; created_by_item references an earlier create_entity proposal item; then target_id is that work.',
  'generate_page(target_id=page): payload={instructions,source_artifact_ids,render_style:color|monochrome,source_candidate_items:[]}; source_candidate_items references earlier reference generation items.',
  'update_settings(target_id=current chat): payload={max_self_regenerations:0..5}; always requires human approval.',
  'autofill_episode_characters(target_id=episode): payload={include_appearance_review:true}; invoke the existing saved-story character/state autofill instead of manually reconstructing a cast.',
  'generate_episode_page_skeleton(target_id=episode): payload={overwrite_existing,preserve_generated_images,apply_production_notes,language}; invoke the existing page-skeleton workflow.',
  'autofill_episode_pages_from_story(target_id=episode): payload={language,production_notes_version?,state_autofill_enabled? OR state_autofill_version/state_assignment_policy}; invoke the existing whole-episode story autofill.',
  'autofill_page_from_scenes(target_id=page): payload={language}; invoke the existing saved-scene page/panel autofill.',
  'show_page_image(target_id=page) and show_entity_images(target_id=entity): attach existing official images without creating a new generation.',
  'delete_entity_reference(target_id=entity): payload contains exact ref_id and removes only the latest confirmed matching reference after destructive approval.',
  'select_primary_entity_reference(target_id=entity): payload contains an existing official ref_id; all storage keys are server-resolved and the selection is separately confirmed.',
  'analyze_reference_attachment(target_id=entity): payload contains only a trusted chat artifact_id and starts the existing separately approved import-analysis job.',
  'confirm_reference_attachment(target_id=entity): payload contains artifact_id+artifact_revision, server-resolved keep_ref_ids, and primary={source:attachment|existing}; it formally binds the upload only after approval.',
  'apply_entity_appearance_review(target_id=character): payload contains one exact field/value returned by official analysis. Catalog values use the existing approved-review rule; canonical free-text/array values are preserved exactly, never guessed or mapped. It is revision-fenced and separately confirmed.',
  'generate_entity_state_reference(target_id=entity): payload={state_id}; uses the existing paid state-reference job. confirm_entity_state_reference uses only state_id+job_id; candidate key/revision are server-read.',
  'suggest_episode_characters, estimate_episode_pages, improve_episode_draft(target_id=episode): use current saved episode data and existing Story AI services; improvement is a suggestion until a separate update_story is approved.',
  'consult_story(target_id=work|chapter|episode): payload={layer,instruction,language}; read-only consultation over authorized saved content.',
  'quote_generation_batch(target_id=work) may inspect missing targets, but Orihime must generate and confirm each page/reference one at a time with generate_page/generate_reference; never accept or resume an auto-confirm batch.',
  'cancel/get_generation_batch_status(target_id=work): payload contains only the exact batch_id; request/payment keys are server-owned.',
  'hide_job(target_id=work): removes the exact authorized job_id from visible history without deleting the job itself.',
  'delete_work(target_id=work), list_work_deletions(target_id=work), get_work_deletion_status(target_id=work,deletion_id): use the durable permanent-deletion journal.',
  'execute_work_action: query get_tool_schema with the exact action name for its authoritative target_kind and command_schema. payload={action,...the specified fields}; never use the action name as operation. create_episode targets its parent chapter; chapter/episode movement and deletion target the existing chapter/episode. IDs for an existing state/scene/balloon/batch/deletion/job belong in the typed payload. Supported actions include create/delete/move chapter or episode, delete_entity, create/update entity_state, create/update/delete scene, replace_panel_entities, apply_page_layout_template, create/update/delete/auto balloons, confirm/reopen page, cancel/hide/retry job, export episode/page.',
].join('\n');

function presentationForWorkAction(action: AgentWorkActionCommand['payload']['action']): AgentPresentationOperation {
  if (['create_chapter', 'delete_chapter', 'move_chapter', 'create_episode', 'delete_episode', 'move_episode'].includes(action)) return 'update_story';
  if (action === 'delete_entity' || action === 'create_entity_state' || action === 'update_entity_state'
    || action === 'show_entity_images' || action === 'delete_entity_reference'
    || action === 'select_primary_entity_reference' || action === 'analyze_reference_attachment' || action === 'confirm_reference_attachment'
    || action === 'apply_entity_appearance_review'
    || action === 'generate_entity_state_reference' || action === 'confirm_entity_state_reference') return 'update_entity';
  if (action === 'suggest_episode_characters' || action === 'estimate_episode_pages'
    || action === 'improve_episode_draft' || action === 'consult_story') return 'update_story';
  if (action === 'apply_page_layout_template') return 'update_layout';
  if (action === 'replace_panel_entities' || action.includes('balloon')) return 'update_panel';
  if (action === 'export_episode' || action === 'export_page' || action === 'show_saved_image') return 'update_page';
  return 'update_page';
}
