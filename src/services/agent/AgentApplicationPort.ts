import type { z } from 'zod';
import type {
  AgentAdoptCandidate, AgentArtifact, AgentCapabilities, AgentChat, AgentMessageReceipt,
  AgentMessagesResponse, AgentProposalDecision, AgentRun, AgentScope, AgentSendMessage,
  AgentUndoConfirm, AgentUndoPreview, agentSettingsRequestSchema, agentUploadImageSchema,
} from '../../../packages/api-contract/src/workAgent.js';
import type { AgentActorScope } from './AgentRepository.js';

export type AgentSettingsRequest = z.infer<typeof agentSettingsRequestSchema>;
export type AgentUploadRequest = z.infer<typeof agentUploadImageSchema>;
export interface AgentApplicationPort {
  capabilities(): AgentCapabilities;
  resolve(scope: AgentActorScope, target: AgentScope): Promise<AgentChat>;
  messages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null }): Promise<AgentMessagesResponse>;
  send(scope: AgentActorScope, chatId: string, input: AgentSendMessage): Promise<AgentMessageReceipt>;
  getRun(scope: AgentActorScope, runId: string): Promise<AgentRun>;
  decide(scope: AgentActorScope, proposalId: string, input: AgentProposalDecision): Promise<AgentRun>;
  cancel(scope: AgentActorScope, runId: string, idempotencyKey: string): Promise<AgentRun>;
  upload(scope: AgentActorScope, chatId: string, input: AgentUploadRequest): Promise<AgentArtifact>;
  settings(scope: AgentActorScope, chatId: string, input: AgentSettingsRequest): Promise<AgentMessageReceipt>;
  adopt(scope: AgentActorScope, artifactId: string, input: AgentAdoptCandidate): Promise<AgentArtifact>;
  previewUndo(scope: AgentActorScope, runId: string): Promise<AgentUndoPreview>;
  confirmUndo(scope: AgentActorScope, undoId: string, input: AgentUndoConfirm): Promise<AgentRun>;
}
