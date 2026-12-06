import { describe, expect, it } from 'vitest';
import { ResourceStaleError } from '../../../../src/domain/errors/index.js';
import type { Episode } from '../../../../src/domain/types/story.js';
import type {
  CharacterAutofillRepository,
  SaveCharacterAutofillCandidatesInput,
} from '../../../../src/repositories/CharacterAutofillRepository.js';
import type { StoryRepository } from '../../../../src/repositories/StoryRepository.js';
import {
  CharacterAutofillService,
  type CharacterAutofillExtractor,
} from '../../../../src/services/story/CharacterAutofillService.js';
import type { StoryAiClientPort } from '../../../../src/services/story/StoryAiClientPort.js';

describe('CharacterAutofillService', () => {
  it('保存直前にも現行の脚本で音源を確認し、登場人物だけを必須にする', async () => {
    const saved = { ...episode(4), storyFullDraft: '場内放送「開演です」\n灯「行こう」' };
    const repository = new FakeCharacterAutofillRepository();
    const service = new CharacterAutofillService(storyRepository([saved, saved]), {} as StoryAiClientPort,
      repository, async () => ({
        candidates: [{ name: '灯', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] }],
        unresolved: [],
      }));
    await service.autofillEpisodeCharacters('user', 'episode', 4);
    expect(repository.input?.requiredNames).toEqual(['灯']);
  });

  it('保存前の再照合でも声だけの人物は必須に戻さず原文にない除外は拒否する', async () => {
    const quote = '山吹は録音で声のみ。';
    const saved = { ...episode(4), storyFullDraft: [quote, '山吹「こんにちは」', '樹「誰？」'].join('\n') };
    for (const evidence of [quote, '山吹は遠くの放送だけ。']) {
      const repository = new FakeCharacterAutofillRepository();
      const service = new CharacterAutofillService(storyRepository([saved, saved]), {} as StoryAiClientPort,
        repository, async () => ({
          candidates: [{ name: '樹', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] }],
          unresolved: [], nonvisualCast: [{ name: '山吹', quote: evidence, reason: 'voice_only' as const }],
        }));
      const result = service.autofillEpisodeCharacters('user', 'episode', 4);
      if (evidence === quote) {
        await expect(result).resolves.toMatchObject({ version: 4 });
        expect(repository.input?.requiredNames).toEqual(['樹']);
      } else {
        await expect(result).rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
        expect(repository.input).toBeNull();
      }
    }
  });

  it('必須話者が未確定の抽出結果は保存処理を呼ばず失敗する', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const savedEpisode = { ...episode(4), storyFullDraft: 'ユイ「いるよ」' };
    const service = new CharacterAutofillService(storyRepository([savedEpisode, savedEpisode]), {} as StoryAiClientPort,
      repository, async () => ({ candidates: [{ name: 'ユイ', entityType: null, freeDescription: null, structuredFields: {}, changes: [] }], unresolved: [] }));

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect(repository.input).toBeNull();
  });

  it('自己紹介で解決した短い必須話者名は正式な候補名として保存境界へ渡す', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const storyFullDraft = '・ミオ 女\n・カブ大臣 男\nミオ「こんにちは」\n大臣「カブ大臣と申します。」';
    const savedEpisode = { ...episode(4), storyFullDraft };
    const service = new CharacterAutofillService(
      storyRepository([savedEpisode, savedEpisode]),
      {} as StoryAiClientPort,
      repository,
      async () => ({ candidates: [
        { name: 'ミオ', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
        { name: 'カブ大臣', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] },
      ], unresolved: [], identityBindings: [
        { surfaceName: '大臣', canonicalName: 'カブ大臣', quote: '大臣「カブ大臣と申します。」' },
      ] }),
    );

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null)).resolves.toMatchObject({ version: 4 });
    expect(repository.input?.requiredNames).toEqual(['ミオ', 'カブ大臣']);
    expect(repository.input?.candidates.find(candidate => candidate.name === 'カブ大臣')?.verifiedAliases).toEqual(['大臣']);
  });

  it('根拠のないidentity bindingを別名として保存境界へ渡さない', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const savedEpisode = { ...episode(4), storyFullDraft: '大臣「誰だ」\nカブ大臣は10歳です。' };
    const service = new CharacterAutofillService(
      storyRepository([savedEpisode, savedEpisode]),
      {} as StoryAiClientPort,
      repository,
      async () => ({
        candidates: [{ name: 'カブ大臣', entityType: 'character', freeDescription: null, structuredFields: {}, changes: [] }],
        unresolved: [],
        identityBindings: [{ surfaceName: '大臣', canonicalName: 'カブ大臣', quote: '大臣は別人かもしれない。' }],
      }),
    );

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null))
      .rejects.toMatchObject({ code: 'CHARACTER_AUTOFILL_INCOMPLETE' });
    expect(repository.input).toBeNull();
  });

  it('未検証aliasを持つ完全一致候補はaliasを保存境界へ渡さない', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const savedEpisode = { ...episode(4), storyFullDraft: 'カブ大臣「はい」' };
    const service = new CharacterAutofillService(
      storyRepository([savedEpisode, savedEpisode]),
      {} as StoryAiClientPort,
      repository,
      async () => ({
        candidates: [{ name: 'カブ大臣', entityType: 'character', verifiedAliases: ['大臣'], freeDescription: null, structuredFields: {}, changes: [] }],
        unresolved: [],
      }),
    );

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null)).resolves.toMatchObject({ version: 4 });
    expect(repository.input?.candidates[0]).not.toHaveProperty('verifiedAliases');
  });

  it('抽出の前後と保存境界で同じ話versionを引き渡す', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const extractor: CharacterAutofillExtractor = async (_client, episode) => ({ candidates: [{
      name: 'ミオ', entityType: 'character', freeDescription: episode.storyFullDraft,
      structuredFields: {}, changes: [],
    }], unresolved: [{quote:'目は緑色。',reason:'ambiguous_character'}] });
    const service = new CharacterAutofillService(
      storyRepository([episode(4), episode(4)]),
      {} as StoryAiClientPort,
      repository,
      extractor,
    );

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null)).resolves.toEqual({
      version: 4,
      characters: [],
      skipped_names: [],
    });
    expect(repository.input).toMatchObject({
      userId: 'user', episodeId: 'episode', version: 4, organizationId: null,
      candidates: [{ name: 'ミオ', freeDescription: 'ミオが立つ。' }],
    });
    expect(repository.input).not.toHaveProperty('review');
  });

  it('抽出中に話が更新された場合は保存を一度も呼ばない', async () => {
    const repository = new FakeCharacterAutofillRepository();
    let extracted = 0;
    const service = new CharacterAutofillService(
      storyRepository([episode(4), episode(5)]),
      {} as StoryAiClientPort,
      repository,
      async () => {
        extracted += 1;
        return { candidates: [], unresolved: [] };
      },
    );

    await expect(service.autofillEpisodeCharacters('user', 'episode', 4, null))
      .rejects.toBeInstanceOf(ResourceStaleError);
    expect(extracted).toBe(1);
    expect(repository.input).toBeNull();
  });
  it('対応クライアントだけに同じ版の未確定の原文を引き渡す', async () => {
    const repository = new FakeCharacterAutofillRepository();
    const unresolved = [{quote:'その目は緑色。',reason:'ambiguous_character' as const}];
    const service = new CharacterAutofillService(storyRepository([episode(2),episode(2)]),
      {} as StoryAiClientPort, repository, async () => ({candidates:[],unresolved}));
    await service.autofillEpisodeCharacters('user','episode',2,null,true);
    expect(repository.input?.review).toEqual({unresolved});
  });
});

class FakeCharacterAutofillRepository implements CharacterAutofillRepository {
  public input: SaveCharacterAutofillCandidatesInput | null = null;

  public async saveCandidates(input: SaveCharacterAutofillCandidatesInput) {
    this.input = input;
    return { version: input.version, characters: [], skipped_names: [] };
  }
}

function storyRepository(episodes: Episode[]): StoryRepository {
  let index = 0;
  return {
    findEpisodeByIdAndUserId: async () => episodes[index++] ?? null,
  } as unknown as StoryRepository;
}

function episode(version: number): Episode {
  const date = new Date('2026-11-20T00:00:00.000Z');
  return {
    id: 'episode', chapterId: 'chapter', order: 1, title: null, purpose: null,
    storyInputMode: 'full', storyFullDraft: 'ミオが立つ。', introduction: null,
    middle: null, climax: null, endingHook: null, estimatedPages: 1,
    entitiesInvolved: [], pageSkeletonGenerated: false, version, editHistory: [],
    status: 'draft', createdAt: date, updatedAt: date,
  };
}
