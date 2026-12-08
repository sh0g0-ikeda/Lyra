import { describe, expect, it, vi } from 'vitest';
import { env } from '../../../../src/lib/env.js';
import type { DatabaseClient, TransactionRunner } from '../../../../src/lib/db.js';
import { createWorkChatAgentRuntime } from '../../../../src/infrastructure/agent/WorkChatAgentRuntime.js';

describe('制作chat runtimeの構築', () => {
  it('機能OFFなら旧schemaに問い合わせずproviderやworkerも作らない', () => {
    const query=vi.fn(); const transaction=vi.fn();
    const database={query,transaction} as DatabaseClient & TransactionRunner;
    expect(createWorkChatAgentRuntime({...env,WORK_CHAT_AGENT_ENABLED:false},database,'canonical')).toBeUndefined();
    expect(query).not.toHaveBeenCalled(); expect(transaction).not.toHaveBeenCalled();
  });
});
