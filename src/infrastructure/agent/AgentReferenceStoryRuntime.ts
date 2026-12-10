import type { OrihimeAdditionalAction } from './OrihimeToolRuntime.js';
import {
  AgentReferenceToolPricing, AgentReferenceToolService, type AgentReferenceToolDependencies,
} from '../../services/agent/AgentReferenceToolService.js';
import { AgentStoryToolService, type AgentStoryToolDependencies } from '../../services/agent/AgentStoryToolService.js';
import type { AgentCreativeRevisionPort } from '../../services/agent/AgentCreativeToolService.js';

export interface AgentReferenceStoryRuntimeDependencies
  extends Omit<AgentReferenceToolDependencies, 'revisions'>,
    Omit<AgentStoryToolDependencies, 'revisions'> {}

/** Builds additive work-action handlers after the canonical creative revision
 * reader exists. The caller composes these with CRUD/management/export tools. */
export function createAgentReferenceStoryActions(
  dependencies: AgentReferenceStoryRuntimeDependencies,
  revisions: AgentCreativeRevisionPort,
): readonly OrihimeAdditionalAction[] {
  const reference = new AgentReferenceToolService({ ...dependencies, revisions });
  const story = new AgentStoryToolService({ ...dependencies, revisions });
  return [
    { handler: reference, pricing: new AgentReferenceToolPricing(dependencies.stateReferences) },
    { handler: story },
  ];
}
