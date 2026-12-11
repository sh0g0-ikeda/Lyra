import type { AgentCommand } from './AgentCommand.js';
import { ValidationError } from '../errors/index.js';

/**
 * Orihime may request the trusted page-estimation action after a manuscript is
 * saved, but a model must never supply a page count as part of a story update.
 * Creation retains the server-side initial default because parsed create input
 * cannot distinguish an omitted default from an explicit client value.
 */
export function assertOrihimePageCountPolicy(command: AgentCommand): void {
  if (command.operation !== 'update_story' || command.payload.layer !== 'episode') return;
  if (Object.hasOwn(command.payload.fields, 'estimated_pages')) {
    throw new ValidationError('Orihimeはページ数を直接指定できません。本文保存後にページ数を推定してください。');
  }
}
