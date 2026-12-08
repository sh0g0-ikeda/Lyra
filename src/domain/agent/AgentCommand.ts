import { z } from 'zod';
import { ValidationError } from '../errors/index.js';
import { createEntityBodySchema, updateEntityBodySchema } from '../../lib/validators/entity.schema.js';
import { updatePanelBodySchema } from '../../lib/validators/panel.schema.js';
import { updatePageSettingsBodySchema } from '../../lib/validators/page.schema.js';
import { replacePanelFramesBodySchema } from '../../lib/validators/panelFrame.schema.js';
import { updateChapterBodySchema, updateEpisodeV2BodySchema, updateWorkBodySchema } from '../../lib/validators/story.schema.js';
import { AGENT_MAX_SELF_REGENERATIONS } from '../../../packages/api-contract/src/workAgent.js';
import { canonicalJson } from './AgentPolicy.js';

const id = z.string().uuid();
const sourceImages = z.array(id).max(4).default([]);
const noStructureChange = (value: { order?: number }): boolean => value.order === undefined;
const storyPayload = z.discriminatedUnion('layer', [
  z.object({ layer: z.literal('work'), fields: updateWorkBodySchema }).strict(),
  z.object({ layer: z.literal('chapter'), fields: updateChapterBodySchema.refine(noStructureChange, 'Chapter restructuring is unavailable') }).strict(),
  z.object({ layer: z.literal('episode'), fields: updateEpisodeV2BodySchema.refine(noStructureChange, 'Episode restructuring is unavailable') }).strict(),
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
]);
export type AgentCommand = z.infer<typeof agentCommandSchema>;
export type AgentMutationCommand = Exclude<AgentCommand, { operation: 'generate_page' | 'generate_reference' | 'update_settings' }>;

export function parseAgentCommand(input: unknown): AgentCommand {
  canonicalJson(input);
  const parsed = agentCommandSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError('Agent edit does not match a supported command');
  return parsed.data;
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
].join('\n');
