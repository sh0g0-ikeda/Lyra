import type { AgentCommand, AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';

export type AgentCommandApproval = 'automatic' | 'important' | 'destructive' | 'paid';

/** Human-review policy is derived from the exact signed command, never from
 * the legacy presentation category or model-authored label. */
export function agentCommandApproval(command: AgentCommand): AgentCommandApproval {
  if (command.operation === 'generate_page' || command.operation === 'generate_reference') return 'paid';
  if (command.operation === 'update_settings') return 'important';
  if (command.operation === 'generate_episode_page_skeleton'
    || command.operation === 'autofill_episode_pages_from_story') return 'important';
  if (command.operation === 'page_structure' && command.payload.type === 'delete') return 'destructive';
  if (command.operation === 'panel_structure' && command.payload.type === 'delete') return 'destructive';
  if (command.operation === 'execute_work_action') return workActionApproval(command.payload.action);
  return 'automatic';
}

export function workActionApproval(action: AgentWorkActionCommand['payload']['action']): AgentCommandApproval {
  if (action === 'show_page_image' || action === 'show_entity_images') return 'automatic';
  if (['delete_chapter', 'delete_episode', 'delete_entity', 'delete_scene', 'delete_balloon', 'delete_work',
    'delete_entity_reference', 'hide_job'].includes(action)) {
    return 'destructive';
  }
  if (action === 'retry_job' || action === 'accept_generation_batch' || action === 'resume_generation_batch'
    || action === 'generate_entity_state_reference' || action === 'analyze_reference_attachment') return 'paid';
  if (['create_chapter', 'move_chapter', 'create_episode', 'move_episode', 'confirm_page', 'reopen_page',
    'cancel_job', 'cancel_generation_batch',
    'confirm_entity_state_reference', 'select_primary_entity_reference', 'confirm_reference_attachment',
    'apply_entity_appearance_review'].includes(action)) return 'important';
  return 'automatic';
}
