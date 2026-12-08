import type { AgentCommand } from '../../domain/agent/AgentCommand.js';

export interface AgentReadRequest {
  tool: 'search_work' | 'get_entity' | 'get_page' | 'get_story' | 'list_pages' | 'search_chats' | 'view_image';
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
  kind: 'respond' | 'propose';
  message: string;
  summary: string;
  impact: string;
  operations: AgentPlannedOperation[];
}
export interface AgentPlannerPort {
  plan(input: {
    instruction: string;
    context: unknown;
    images: AgentReadResult['images'];
    read: (request: AgentReadRequest) => Promise<AgentReadResult>;
    assertActive?: () => Promise<void>;
  }): Promise<AgentPlan>;
  review(input: {
    instruction: string;
    imageUrl: string;
    references: AgentReadResult['images'];
  }): Promise<{ passed: boolean; issues: string[]; correction: string }>;
}
