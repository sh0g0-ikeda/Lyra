import type { z } from 'zod';
import type {
  OrihimeBalance, OrihimeChargeRequest, OrihimeChatResetRequest, OrihimeChoiceDecision, OrihimeChoiceReply, OrihimeMessagesResponse,
  OrihimeSettingsRequest, orihimeCapabilitiesSchema,
} from '../../../packages/api-contract/src/orihime.js';
import type { AgentChat, AgentMessageReceipt, AgentRun, AgentSendMessage } from '../../../packages/api-contract/src/workAgent.js';
import type { AgentActorScope } from './AgentRepository.js';

/** Additive protocol: released /api/agent DTOs remain byte-shape compatible. */
export interface OrihimeApplicationPort {
  capabilities(): z.infer<typeof orihimeCapabilitiesSchema>;
  resolve(scope: AgentActorScope, target: { type: 'episode'; id: string }): Promise<AgentChat>;
  reset(scope: AgentActorScope, chatId: string, input: OrihimeChatResetRequest): Promise<AgentChat>;
  messages(scope: AgentActorScope, chatId: string, query: { limit: number; cursor: string | null; choiceDetails?: boolean }): Promise<OrihimeMessagesResponse>;
  send(scope: AgentActorScope, chatId: string, input: AgentSendMessage, budgetPolicyVersion?: 1 | 2): Promise<AgentMessageReceipt>;
  decideChoice(scope: AgentActorScope, choiceId: string, input: OrihimeChoiceDecision): Promise<AgentRun>;
  replyToChoice(scope: AgentActorScope, choiceId: string, input: OrihimeChoiceReply): Promise<AgentRun>;
  readBalance(scope: AgentActorScope, budgetPolicyVersion?: 1 | 2): Promise<OrihimeBalance>;
  updateSettings(scope: AgentActorScope, input: OrihimeSettingsRequest, budgetPolicyVersion?: 1 | 2): Promise<OrihimeBalance>;
  charge(scope: AgentActorScope, input: OrihimeChargeRequest, budgetPolicyVersion?: 1 | 2): Promise<OrihimeBalance>;
}
