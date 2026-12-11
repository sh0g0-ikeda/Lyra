import { orihimeChatResetRequestSchema, type OrihimeChatResetRequest } from '../../../packages/api-contract/src/orihime.js';
import type { AgentActorScope, AgentChatRecord, AgentRepositoryPort } from './AgentRepository.js';

/** Keeps audit state durable while severing every user/model reference path. */
export class AgentChatResetService {
  public constructor(private readonly repository: Pick<AgentRepositoryPort, 'resetEpisodeChat'>) {}

  public reset(scope: AgentActorScope, chatId: string, input: OrihimeChatResetRequest): Promise<AgentChatRecord> {
    const parsed = orihimeChatResetRequestSchema.parse(input);
    return this.repository.resetEpisodeChat({ ...scope, chatId, idempotencyKey: parsed.idempotency_key });
  }
}
