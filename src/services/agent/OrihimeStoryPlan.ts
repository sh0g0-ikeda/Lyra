import { assertOrihimePageCountPolicy } from '../../domain/agent/OrihimePageCountPolicy.js';
import { ValidationError } from '../../domain/errors/index.js';
import type { AgentPlannedOperation } from './AgentPlanner.js';
import { parseOrihimeScreenplay } from './OrihimeStoryDialogue.js';
import { validateOrihimeStorySetup, type OrihimeStorySetupEpisode } from './OrihimeStorySetup.js';

/** New Orihime manuscript proposals carry source-grounded cast evidence.
 * A consultation result is never treated as a saved manuscript. */
export async function validateOrihimeStoryOperations(
  operations: readonly AgentPlannedOperation[],
  loadEpisode: (episodeId: string) => Promise<OrihimeStorySetupEpisode>,
): Promise<void> {
  for (const { command } of operations) {
    assertOrihimePageCountPolicy(command);
    if (command.operation === 'update_story' && command.payload.layer === 'episode') {
      const { fields, story_setup: setup } = command.payload;
      if (typeof fields.story_full_draft !== 'string' || fields.story_full_draft.trim().length === 0) continue;
      if (fields.story_input_mode !== 'full') throw new ValidationError('脚本本文は全文入力として保存してください。');
      const screenplay = parseOrihimeScreenplay(fields.story_full_draft);
      validateOrihimeStorySetup({
        storyInputMode: 'full', storyFullDraft: fields.story_full_draft,
        introduction: null, middle: null, climax: null, endingHook: null,
        productionNotesEnabled: fields.production_notes_enabled === true,
      }, setup);
      const declared = new Set((setup?.characters ?? []).map(character => character.name.normalize('NFKC').trim()));
      if (declared.size !== screenplay.characters.length || screenplay.characters.some(character => !declared.has(character.name.normalize('NFKC').trim()))) {
        throw new ValidationError('冒頭の登場人物全員の名前と具体的な外見を本文に揃えてください。');
      }
    }
    if (command.operation === 'autofill_episode_characters') {
      validateOrihimeStorySetup(await loadEpisode(command.target_id), command.payload.story_setup);
    }
  }
}
