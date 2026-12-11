import { ValidationError } from '../../domain/errors/index.js';
import { splitStoryManuscriptForEditing, StoryManuscriptError } from '../../../packages/api-contract/src/storyManuscript.js';

export interface StoryChoice { label: string; description?: string; value: string }
export type StoryChoicePurpose = 'story_direction' | 'character_setup' | 'story_checkpoint' | 'general';
export const STORY_CHECKPOINT_CHOICES: readonly StoryChoice[] = Object.freeze([
  { label: 'ストーリーをもっと深ぼる', description: '設定や展開をもう少し相談する', value: 'ストーリーをもっと深ぼる' },
  { label: 'いったん今の設定でストーリーを作る', description: '名前・外見・場面・台詞の不足だけを補い、脚本をまとめて入力する案を確認する', value: 'いったん今の設定でストーリーを作る' },
]);
interface ScreenplayCharacter { name: string; profile: string }
export interface OrihimeScreenplay {
  title: string;
  characters: ScreenplayCharacter[];
  sceneCount: number;
  dialogueCount: number;
}
const formatError = (): ValidationError => new ValidationError(
  '脚本は、タイトル、冒頭の登場人物名と外見、○場所（時間）、字下げしたト書き、名前「台詞」を揃えてから入力してください。',
);

/** Matches the supplied screenplay structure. This validates an explicit output
 * contract; source-grounded physical evidence is checked separately before saves/extraction. */
export function parseOrihimeScreenplay(draft: string): OrihimeScreenplay {
  let screenplay = draft;
  try {
    // Commands stay byte-for-byte in the saved draft. Only their separated prose
    // is inspected here, matching the downstream autofill/parser contract.
    screenplay = splitStoryManuscriptForEditing(draft).map(part => {
      if (part.kind === 'prose') return part.text;
      return /^[ \t]*(?:===|＝＝＝|---|ーーー)[ \t]*(?:\r?\n)?$/u.test(part.text) ? '\n' : '\n\n';
    }).join('');
  } catch (error) {
    if (error instanceof StoryManuscriptError) throw new ValidationError(error.message);
    throw error;
  }
  const lines = screenplay.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n').split('\n').filter(line => line.trim().length > 0);
  const title = /^タイトル[：:]\s*(.+)$/u.exec(lines[0]?.trim() ?? '')?.[1]?.trim();
  if (!title || lines[1]?.trim() !== '登場人物') throw formatError();
  const firstScene = lines.findIndex(line => /^○/u.test(line.trim()));
  if (firstScene < 3) throw formatError();
  const characters = lines.slice(2, firstScene).map(line => {
    const entry = /^[・●*-]\s*(.+)$/u.exec(line.trim())?.[1];
    if (entry === undefined) throw formatError();
    const match = /^(.+?)[（(][^）)]*[）)]\s*(.+)$/u.exec(entry)
      ?? /^(.+?)(?:\u3000+| {2,}|[：:]\s*)(.+)$/u.exec(entry);
    const name = match?.[1]?.trim(), profile = match?.[2]?.trim();
    if (!name || name.length > 100 || !profile || /[「」]/u.test(name)) throw formatError();
    return { name, profile };
  });
  const normalizedNames = characters.map(character => character.name.normalize('NFKC').toLowerCase());
  if (new Set(normalizedNames).size !== characters.length) throw formatError();
  const names = new Set(characters.map(character => character.name));
  let sceneCount = 0, dialogueCount = 0, sceneStaging = 0;
  for (const line of lines.slice(firstScene)) {
    const text = line.trim();
    if (text.startsWith('○')) {
      if (sceneCount > 0 && sceneStaging === 0) throw formatError();
      if (!/^○\s*.+[（(][^）)]+[）)]$/u.test(text)) throw formatError();
      sceneCount += 1; sceneStaging = 0;
      continue;
    }
    // Signboards and quoted text inside a staging line are visual directions,
    // not unattributed dialogue.
    if (/^(?:\u3000+|\t+| {2,})\S/u.test(line)) { sceneStaging += 1; continue; }
    const speech = /^([^「」]+)「([^」]+)」([^「」]*)$/u.exec(text);
    if (speech === null) throw formatError();
    const speaker = speech[1]!.trim().replace(/\s*[（(][^）)]*[）)]$/u, '').trim();
    if (!names.has(speaker)) throw new ValidationError('台詞の話者を冒頭の登場人物名と揃えてください。');
    dialogueCount += 1;
  }
  if (sceneCount === 0 || sceneStaging === 0 || dialogueCount === 0) throw formatError();
  const body = lines.slice(firstScene).join('\n');
  if (characters.some(character => !body.includes(character.name))) throw formatError();
  return { title, characters, sceneCount, dialogueCount };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
export function isOrihimePlannerContext(context: unknown): boolean {
  return record(record(context)?.selected)?.origin === 'orihime_v2';
}

interface StoryCheckpointState {
  draftRequested: boolean;
  meaningfulAnswerCount: number;
}

function storyCheckpointState(context: unknown): StoryCheckpointState {
  const followUps = record(context)?.current_user_followups;
  const rows = Array.isArray(followUps) ? followUps.map(item => record(item)) : [];
  const values = rows.map(item => item?.value);
  // Choosing deeper opens another consultation window instead of looping back immediately.
  const lastDecision = Math.max(values.lastIndexOf(STORY_CHECKPOINT_CHOICES[0]!.value), values.lastIndexOf(STORY_CHECKPOINT_CHOICES[1]!.value));
  const draftRequested = lastDecision >= 0 && values[lastDecision] === STORY_CHECKPOINT_CHOICES[1]!.value;
  const meaningfulAnswerCount = rows.slice(lastDecision + 1).filter(item => {
    const value = item?.value;
    if (typeof value !== 'string' || STORY_CHECKPOINT_CHOICES.some(choice => choice.value === value)) return false;
    const displayText = item?.display_text;
    const answer = typeof displayText === 'string' ? displayText : value;
    return answer.trim().length > 0;
  }).length;
  return { draftRequested, meaningfulAnswerCount };
}

export function shouldDeferStoryCheckpoint(purpose: StoryChoicePurpose | undefined, context: unknown): boolean {
  if (purpose !== 'story_checkpoint') return false;
  const state = storyCheckpointState(context);
  return !state.draftRequested && state.meaningfulAnswerCount < 4;
}

/** A story consultation reaches an explicit checkpoint after a sustained set of
 * meaningful answers. Character setup and unrelated clarification stay free. */
export function selectStoryChoices(choices: readonly StoryChoice[], purpose: StoryChoicePurpose | undefined, context: unknown): StoryChoice[] {
  const state = storyCheckpointState(context);
  if ((purpose === 'story_checkpoint' || purpose === 'story_direction')
    && state.meaningfulAnswerCount >= 4 && !state.draftRequested) {
    return STORY_CHECKPOINT_CHOICES.map(choice => ({ ...choice }));
  }
  return choices.map(choice => ({ ...choice }));
}
export function presentOrihimeMessage(message: string): string {
  const text = message.trim();
  if (text.length === 0) return text;
  if (text.endsWith('コト！')) return text;
  if (/コト[!。]?$/u.test(text)) return text.replace(/コト[!。]?$/u, 'コト！');
  if (/[?？]$/u.test(text)) return text + ' コト！';
  return text.replace(/[!！。]+$/u, '') + '、コト！';
}

/** Default editor length is not an authoring constraint. Only the estimator
 * tool's fresh result may establish a page count after the manuscript is saved. */
export function omitOrihimePageCountHints(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitOrihimePageCountHints);
  const row = record(value);
  if (row === null) return value;
  return Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'estimatedPages' && key !== 'estimated_pages')
    .map(([key, item]) => [key, omitOrihimePageCountHints(item)]));
}
