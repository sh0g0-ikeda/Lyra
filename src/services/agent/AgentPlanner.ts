import type { AgentCommand } from '../../domain/agent/AgentCommand.js';
import type { AgentImageReviewContext } from './AgentImageReviewContext.js';

export interface AgentReadRequest {
  tool: 'search_work' | 'get_entity' | 'get_page' | 'get_story' | 'list_pages' | 'search_chats' | 'view_image'
    | 'list_jobs' | 'get_job' | 'list_generation_batches' | 'get_generation_readiness' | 'get_tool_schema';
  target_id: string | null;
  query: string;
  cursor: string | null;
}
export interface AgentReadResult {
  data: unknown;
  images: Array<{ id: string; url: string; label: string }>;
}
export interface AgentPlannedOperation {
  id: string;
  label: string;
  command: AgentCommand;
  dependsOn: string[];
}
export interface AgentPlan {
  kind: 'respond' | 'propose' | 'continue' | 'choose';
  message: string;
  summary: string;
  impact: string;
  operations: AgentPlannedOperation[];
  /** Exact persisted proposal item selected after observing a prior tool result. */
  continueOperationId?: string;
  choices?: Array<{ label: string; description?: string; value: string }>;
}
export interface AgentApprovedOperationChoice {
  id: string;
  label: string;
}
export interface AgentPlannerPort {
  plan(input: {
    instruction: string;
    context: unknown;
    images: AgentReadResult['images'];
    read: (request: AgentReadRequest) => Promise<AgentReadResult>;
    assertActive?: () => Promise<void>;
    approvedOperations?: AgentApprovedOperationChoice[];
  }): Promise<AgentPlan>;
  /** Optional for released deterministic test adapters. Production planners use
   * this after each durable tool receipt so the next decision observes results. */
  next?(input: Parameters<AgentPlannerPort['plan']>[0]): Promise<AgentPlan>;
  review(input: {
    instruction: string;
    imageUrl: string;
    references: AgentReadResult['images'];
    context: AgentImageReviewContext;
  }): Promise<{ passed: boolean; issues: string[]; correction: string }>;
}
