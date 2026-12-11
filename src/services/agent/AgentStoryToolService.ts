import { ValidationError } from '../../domain/errors/index.js';
import type { Episode } from '../../domain/types/story.js';
import type { StoryEpisodeDraftFields } from '../../domain/types/storyAi.js';
import { canResumeOrihimeStepPreparation, withOrihimeStepProviderReplay } from '../../infrastructure/openai/OrihimeStepOpenAIMeter.js';
import type { StoryRepository } from '../../repositories/StoryRepository.js';
import type { StoryCollaborationServicePort } from '../story/StoryCollaborationService.js';
import type { AgentWorkActionCommand } from '../../domain/agent/AgentCommand.js';
import type { AgentActionExecutionContext, AgentActionExecutionResult } from './AgentOperationService.js';
import type { AgentCreativeRevisionPort, AgentWorkActionHandlerPort } from './AgentCreativeToolService.js';
import type { DatabaseClient } from '../../lib/db.js';
import type { AgentWorkScope } from '../../repositories/AgentWorkRepository.js';

type StoryAction = Extract<AgentWorkActionCommand['payload']['action'],
  'suggest_episode_characters' | 'estimate_episode_pages' | 'improve_episode_draft' | 'consult_story'>;

const STORY_ACTIONS: ReadonlySet<StoryAction> = new Set([
  'suggest_episode_characters', 'estimate_episode_pages', 'improve_episode_draft', 'consult_story',
]);

export interface AgentStoryToolDependencies {
  story: StoryCollaborationServicePort;
  repository: Pick<StoryRepository, 'findEpisodeByIdAndUserId'>;
  revisions: AgentCreativeRevisionPort;
  /** Orihime runtime alone composes the trusted estimate with an approved
   * mutation. Legacy adapters remain read-only. */
  pageCountApply?: {
    readRevision(input: { scope: AgentWorkScope; episodeId: string }): Promise<string>;
    apply(client: DatabaseClient, input: { scope: AgentWorkScope; episodeId: string; estimatedPages: number; expectedRevision: string }): Promise<{
      afterRevision: string;
      result: Record<string, unknown>;
    }>;
  };
}

interface PreparedStoryResult {
  operation: 'story_consultation';
  action: StoryAction;
  targetId: string;
  actorUserId: string;
  organizationId: string | null;
  result: Record<string, unknown>;
  estimatedPageCount?: number;
  pageCountRevision?: string;
}

/** Read-only Story AI adapter. Provider output is persisted before its receipt is
 * committed, so a lease reclaim restores the exact suggestion instead of calling
 * the provider again. Applying it never mutates the saved manuscript. */
export class AgentStoryToolService implements AgentWorkActionHandlerPort {
  public constructor(private readonly dependencies: AgentStoryToolDependencies) {}

  public supports(action: AgentWorkActionCommand['payload']['action']): boolean {
    return STORY_ACTIONS.has(action as StoryAction);
  }

  public canResumePreparation(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }): Promise<boolean> {
    return canResumeOrihimeStepPreparation(context.step.id, context.claim.leaseToken);
  }

  public async execute(context: AgentActionExecutionContext & { command: AgentWorkActionCommand }): Promise<AgentActionExecutionResult> {
    const action = context.command.payload.action;
    if (!this.supports(action)) throw new ValidationError(`Agent story action is unavailable: ${action}`);
    const pageCountRevision = action === 'estimate_episode_pages' && this.dependencies.pageCountApply !== undefined
      ? await this.dependencies.pageCountApply.readRevision({ scope: context.scope, episodeId: context.command.target_id }) : undefined;
    const result = await withOrihimeStepProviderReplay(context.step.id, context.claim.leaseToken,
      () => this.run(context, action as StoryAction));
    const estimatedPageCount = action === 'estimate_episode_pages' ? pageCountFromEstimate(result) : undefined;
    return this.prepared(context, {
      operation: 'story_consultation', action: action as StoryAction, targetId: context.command.target_id,
      actorUserId: context.scope.actorUserId, organizationId: context.scope.organizationId, result,
      ...(estimatedPageCount === undefined ? {} : { estimatedPageCount, pageCountRevision }),
    });
  }

  public restorePrepared(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
    payload: unknown,
  ): Extract<AgentActionExecutionResult, { kind: 'prepared' }> {
    const parsed = parsePreparedStoryResult(payload);
    if (parsed.action !== context.command.payload.action || parsed.targetId !== context.command.target_id
      || parsed.actorUserId !== context.scope.actorUserId || parsed.organizationId !== context.scope.organizationId) {
      throw new ValidationError('Prepared story result does not match the approved scope');
    }
    return this.prepared(context, parsed);
  }

  private prepared(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
    payload: PreparedStoryResult,
  ): Extract<AgentActionExecutionResult, { kind: 'prepared' }> {
    return { kind: 'prepared', payload, apply: async (client) => {
      if (payload.estimatedPageCount !== undefined && payload.pageCountRevision !== undefined && this.dependencies.pageCountApply !== undefined) {
        const applied = await this.dependencies.pageCountApply.apply(client, {
          scope: context.scope, episodeId: context.command.target_id,
          estimatedPages: payload.estimatedPageCount, expectedRevision: payload.pageCountRevision,
        });
        return { kind: 'completed', afterRevision: applied.afterRevision,
          result: { ...payload.result, applied: applied.result } };
      }
      return { kind: 'completed',
        afterRevision: await this.dependencies.revisions.read(context.scope, context.command, client),
        result: payload.result,
      };
    } };
  }

  private async run(
    context: AgentActionExecutionContext & { command: AgentWorkActionCommand },
    action: StoryAction,
  ): Promise<Record<string, unknown>> {
    const { actorUserId, organizationId } = context.scope;
    const payload = context.command.payload;
    if (action === 'consult_story') {
      if (payload.action !== 'consult_story') throw new ValidationError('Story consultation payload is invalid');
      const stream = await this.dependencies.story.collaborate(actorUserId, {
        layer: payload.layer, targetId: context.command.target_id, instruction: payload.instruction,
        language: payload.language,
        context: { currentDraft: null, selectedText: null, userNotes: null, focusPoints: [], constraints: [] },
      }, organizationId);
      let consultation = '';
      for await (const chunk of stream) consultation += chunk;
      return { workflow: action, target_id: context.command.target_id, consultation };
    }
    const episode = await this.requireEpisode(context.command.target_id, actorUserId, organizationId);
    if (action === 'suggest_episode_characters') {
      if (this.dependencies.story.suggestEpisodeCharacters === undefined) throw new ValidationError('Character suggestions are unavailable');
      const suggestions = await this.dependencies.story.suggestEpisodeCharacters(
        actorUserId, episode.id, episode.version, episode.productionNotesEnabled === true, organizationId,
      );
      return { workflow: action, episode_id: episode.id, version: suggestions.version, characters: suggestions.characters };
    }
    if (action === 'estimate_episode_pages') {
      if (payload.action !== 'estimate_episode_pages' || this.dependencies.story.estimateEpisodePages === undefined) {
        throw new ValidationError('Episode page estimation is unavailable');
      }
      const estimate = await this.dependencies.story.estimateEpisodePages(actorUserId, {
        episodeId: episode.id, baseDraft: episodeDraft(episode),
        productionNotesEnabled: episode.productionNotesEnabled === true, language: payload.language,
      }, organizationId);
      return { workflow: action, episode_id: episode.id, ...estimate };
    }
    if (payload.action !== 'improve_episode_draft') throw new ValidationError('Episode improvement payload is invalid');
    const improvement = await this.dependencies.story.improveEpisodeDraft(actorUserId, {
      episodeId: episode.id, instruction: payload.instruction, language: payload.language,
      includeProductionNotes: payload.include_production_notes, baseDraft: episodeDraft(episode),
    }, organizationId);
    return { workflow: action, episode_id: episode.id, suggestion: improvement };
  }

  private async requireEpisode(id: string, userId: string, organizationId: string | null): Promise<Episode> {
    const episode = await this.dependencies.repository.findEpisodeByIdAndUserId(id, userId, organizationId);
    if (episode === null) throw new ValidationError('Episode is unavailable in this scope');
    return episode;
  }
}

function episodeDraft(episode: Episode): StoryEpisodeDraftFields {
  return {
    title: episode.title, purpose: episode.purpose, storyInputMode: episode.storyInputMode,
    storyFullDraft: episode.storyFullDraft, introduction: episode.introduction, middle: episode.middle,
    climax: episode.climax, endingHook: episode.endingHook,
  };
}

function parsePreparedStoryResult(value: unknown): PreparedStoryResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidationError('Prepared story result is invalid');
  const row = value as Record<string, unknown>;
  if (row.operation !== 'story_consultation' || typeof row.action !== 'string' || !STORY_ACTIONS.has(row.action as StoryAction)
    || typeof row.targetId !== 'string' || typeof row.actorUserId !== 'string'
    || !(row.organizationId === null || typeof row.organizationId === 'string')
    || typeof row.result !== 'object' || row.result === null || Array.isArray(row.result)
    || !(row.estimatedPageCount === undefined || (typeof row.estimatedPageCount === 'number'
      && Number.isSafeInteger(row.estimatedPageCount) && row.estimatedPageCount > 0
      && typeof row.pageCountRevision === 'string' && row.pageCountRevision.length > 0))) {
    throw new ValidationError('Prepared story result is invalid');
  }
  return row as unknown as PreparedStoryResult;
}

function pageCountFromEstimate(result: Record<string, unknown>): number {
  const value = result.explicit_page_count ?? result.estimated_pages;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ValidationError('Episode page estimate is invalid');
  }
  return value;
}
