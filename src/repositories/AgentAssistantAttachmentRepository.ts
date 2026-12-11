import { ConflictError, NotFoundError } from '../domain/errors/index.js';
import type { AgentAssistantAttachmentPort } from '../services/agent/AgentExportJobToolService.js';
import type { AgentRepositoryPort } from '../services/agent/AgentRepository.js';

/** Serializes append/replay with the active run lease; an interrupted tool can
 * safely publish the same saved image again without duplicating its message. */
export class PostgresAgentAssistantAttachmentRepository implements AgentAssistantAttachmentPort {
  public constructor(private readonly repository: Pick<AgentRepositoryPort, 'transaction'>) {}

  public async appendAttachment(input: Parameters<AgentAssistantAttachmentPort['appendAttachment']>[0]): Promise<void> {
    await this.repository.transaction(async (transaction, client) => {
      const run = await transaction.lockRunForStep({ runId: input.runId, leaseToken: input.leaseToken });
      if (run === null || run.cancelRequestedAt !== null || run.chatId !== input.chatId
        || run.actorUserId !== input.scope.actorUserId || run.organizationId !== input.scope.organizationId) {
        throw new ConflictError('Image publication lease is stale');
      }
      const bound = await client.query(`SELECT steps.id FROM agent_run_steps steps
        JOIN agent_chats chats ON chats.id=$3::uuid AND chats.work_id=$6::uuid AND chats.retired_at IS NULL
        JOIN agent_image_artifacts images ON images.id=$4::uuid AND images.chat_id=chats.id AND images.work_id=chats.work_id
          AND images.owner_user_id=$5::uuid AND images.organization_id IS NOT DISTINCT FROM $7::uuid
          AND images.upload_state='ready' AND images.status<>'discarded' AND images.s3_key IS NOT NULL
        WHERE steps.id=$1::uuid AND steps.run_id=$2::uuid AND steps.idempotency_key=$8::uuid FOR SHARE OF images`,
      [input.stepId, input.runId, input.chatId, input.attachmentId, input.scope.actorUserId, input.scope.workId,
        input.scope.organizationId, input.idempotencyKey]);
      if (bound.rowCount !== 1) throw new NotFoundError('Image publication target is unavailable');
      const existing = await client.query(`SELECT id FROM agent_chat_messages WHERE run_id=$1::uuid AND role='assistant'
        AND context->>'attachment_step_id'=$2 AND $3::uuid=ANY(attachment_ids) LIMIT 1`,
      [input.runId, input.stepId, input.attachmentId]);
      if (existing.rowCount !== 0) return;
      await transaction.appendAssistantMessage({ runId: input.runId, leaseToken: input.leaseToken,
        text: input.text, attachmentIds: [input.attachmentId], context: { attachment_step_id: input.stepId } });
    });
  }
}
