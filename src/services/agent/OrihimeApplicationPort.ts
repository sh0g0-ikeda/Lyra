import type { z } from 'zod';
import type {
  OrihimeBalance, OrihimeChargeRequest, OrihimeChoiceDecision, OrihimeMessagesResponse,
  OrihimeSettingsRequest, orihimeCapabilitiesSchema,
} from '../../../packages/api-contract/src/orihime.js';
import type { AgentChat, AgentMessageReceipt, AgentRun, AgentSendMessage } from '../../../packages/api-contract/src/workAgent.js';
import type { AgentActorScope } from './AgentRepository.js';

/** Additive protocol: released /api/agent DTOs remain byte-shape compatible. */
export interface OrihimeApplicationPort {
  capabilities(): z.infer<typeof orihimeCapabilitiesSchema>;
  resolve(scope: AgentActorScope, target: { type: 'episode'; id: string }): Promise<AgentChat>;
  messages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null }): Promise<OrihimeMessagesResponse>;
  send(scope: AgentActorScope, chatId: string, input: AgentSendMessage): Promise<AgentMessageReceipt>;
  decideChoice(scope: AgentActorScope, choiceId: string, input: OrihimeChoiceDecision): Promise<AgentRun>;
  readBalance(scope: AgentActorScope): Promise<OrihimeBalance>;
  updateSettings(scope: AgentActorScope, input: OrihimeSettingsRequest): Promise<OrihimeBalance>;
  charge(scope: AgentActorScope, input: OrihimeChargeRequest): Promise<OrihimeBalance>;
}
