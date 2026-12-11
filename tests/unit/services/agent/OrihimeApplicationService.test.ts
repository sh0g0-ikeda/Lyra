import { describe, expect, it, vi } from 'vitest';

import { NotFoundError } from '../../../../src/domain/errors/index.js';
import type { OrihimeBudgetSnapshot } from '../../../../src/repositories/OrihimeBudgetRepository.js';
import type { AgentRunRecord } from '../../../../src/services/agent/AgentRepository.js';
import {
  OrihimeApplicationService,
  type OrihimeApplicationDependencies,
} from '../../../../src/services/agent/OrihimeApplicationService.js';

const actorUserId = '11111111-1111-4111-8111-111111111111';
const organizationId = '22222222-2222-4222-8222-222222222222';
const workId = '33333333-3333-4333-8333-333333333333';
const episodeId = '44444444-4444-4444-8444-444444444444';
const chatId = '55555555-5555-4555-8555-555555555555';
const messageId = '66666666-6666-4666-8666-666666666666';
const runId = '77777777-7777-4777-8777-777777777777';
const choiceId = '88888888-8888-4888-8888-888888888888';
const optionId = '99999999-9999-4999-8999-999999999999';
const idempotencyKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const now = '2026-12-10T00:00:00.000Z';
const personalScope = { actorUserId, organizationId: null } as const;
const organizationScope = { actorUserId, organizationId } as const;

const publicRun = {
  id: runId, chat_id: chatId, request_message_id: messageId, status: 'waiting_user' as const,
  wait_reason: 'clarification' as const, state_version: 2, created_at: now, updated_at: now,
  proposal: null, steps: [], candidates: [], error: null, can_undo: false,
};
const publicChat = {
  id: chatId, work_id: workId, scope: { type: 'episode' as const, id: episodeId },
  created_at: now, updated_at: now, max_self_regenerations: 2,
};
const publicMessage = {
  id: messageId, chat_id: chatId, sequence: 1, role: 'assistant' as const, text: '選んでください',
  run_id: runId, attachment_ids: [], created_at: now,
};
const publicChoice = {
  id: choiceId, run_id: runId, version: 2, digest: 'b'.repeat(64), prompt: 'どちらにしますか？',
  options: [{ id: optionId, label: '王道' }, { id: idempotencyKey, label: '意外性', description: '黒幕を変える' }],
  expires_at: now,
};

describe('OrihimeApplicationService', () => {
  it('新料金DBへの移行前は旧APIを継続しpolicy2だけ副作用なしで明示的に拒否する', async () => {
    const dependencies = fakeDependencies();
    const service = new OrihimeApplicationService(dependencies, {
      enabled: true, drainEnabled: false, costCapPerCreditMicroJpy: 8_500_000n,
    });
    const failure = { code: 'ORIHIME_POLICY_NOT_READY', statusCode: 409 };
    await expect(service.readBalance(personalScope, 2)).rejects.toMatchObject(failure);
    await expect(service.charge(personalScope, { credits: 1, idempotency_key: idempotencyKey }, 2)).rejects.toMatchObject(failure);
    await expect(service.updateSettings(personalScope, { auto_charge_enabled: false, idempotency_key: idempotencyKey }, 2)).rejects.toMatchObject(failure);
    await expect(service.send(personalScope, chatId, { client_request_id: idempotencyKey, text: '相談', attachment_ids: [] }, 2)).rejects.toMatchObject(failure);
    expect(dependencies.budget.ensure).not.toHaveBeenCalled();
    expect(dependencies.budget.charge).not.toHaveBeenCalled();
    expect(dependencies.budget.updateAutoCharge).not.toHaveBeenCalled();
    expect(dependencies.legacy.sendOrihime).not.toHaveBeenCalled();
    await expect(service.readBalance(personalScope)).resolves.toMatchObject({ credits_per_full_charge: 10, percent_per_credit: 10 });
  });
  it('新料金表示を選んだ場合だけ1クレジット1%とし同じ残高を旧表示でも読める', async () => {
    const dependencies = fakeDependencies();
    const service = createService(dependencies);
    const oldBalance = await service.readBalance(personalScope);
    const newBalance = await service.readBalance(personalScope, 2);
    expect(oldBalance).toMatchObject({ credits_per_full_charge: 10, percent_per_credit: 10 });
    expect(newBalance).toMatchObject({ credits_per_full_charge: 100, percent_per_credit: 1 });
    expect(newBalance.balance_percent).toBe(oldBalance.balance_percent / 10);
    expect(dependencies.budget.charge).not.toHaveBeenCalled();
  });

  it('新料金の依頼の場合に初期付与と永続化へ同じ料金バージョンを渡す', async () => {
    const dependencies = fakeDependencies();
    const service = createService(dependencies);
    const request = { client_request_id: idempotencyKey, text: 'ストーリーを相談したい', attachment_ids: [] };
    await service.send(personalScope, chatId, request, 2);
    expect(dependencies.budget.ensure).toHaveBeenCalledWith(personalScope, 2);
    expect(dependencies.legacy.sendOrihime).toHaveBeenCalledWith(personalScope, chatId, request, 2);
  });

  it('v2 capabilityを返し、episodeだけをlegacy resolveへ渡す', async () => {
    const dependencies = fakeDependencies();
    const service = createService(dependencies);
    expect(service.capabilities()).toEqual({ enabled: true, contract_version: 2,
      max_self_regenerations: 2, max_upload_bytes: 5 * 1024 * 1024 });
    await expect(service.resolve(personalScope, { type: 'episode', id: episodeId })).resolves.toEqual(publicChat);
    expect(dependencies.legacy.resolve).toHaveBeenCalledWith(personalScope, { type: 'episode', id: episodeId });
  });

  it('drain中は新規resolveとsendを拒否し、既存messagesと会話リセットは使える', async () => {
    const dependencies = fakeDependencies();
    const service = new OrihimeApplicationService(dependencies, {
      costCapPerCreditMicroJpy: 7_000_000n, enabled: false, drainEnabled: true,
    });
    expect(service.capabilities()).toEqual({ enabled: false, drain_enabled: true, contract_version: 2,
      max_self_regenerations: 2, max_upload_bytes: 5 * 1024 * 1024 });
    await expect(service.resolve(personalScope, { type: 'episode', id: episodeId })).rejects.toThrow('unavailable');
    await expect(service.send(personalScope, chatId, {
      client_request_id: idempotencyKey, text: '新しい依頼', attachment_ids: [],
    })).rejects.toThrow('unavailable');
    await expect(service.messages(personalScope, chatId, { limit: 20, cursor: null }))
      .resolves.toMatchObject({ chat: publicChat });
    await expect(service.reset(personalScope, chatId, { confirm: true, idempotency_key: idempotencyKey }))
      .resolves.toEqual(publicChat);
    expect(dependencies.legacy.resetEpisodeChat).toHaveBeenCalledWith(
      personalScope, chatId, { confirm: true, idempotency_key: idempotencyKey },
    );
    expect(dependencies.legacy.resolve).not.toHaveBeenCalled();
    expect(dependencies.legacy.sendOrihime).not.toHaveBeenCalled();
  });

  it('enabledとdrainが両方offなら既存会話操作も拒否する', async () => {
    const dependencies = fakeDependencies();
    const service = new OrihimeApplicationService(dependencies, {
      costCapPerCreditMicroJpy: 7_000_000n, enabled: false, drainEnabled: false,
    });
    await expect(service.messages(personalScope, chatId, { limit: 20, cursor: null })).rejects.toThrow('unavailable');
    await expect(service.reset(personalScope, chatId, { confirm: true, idempotency_key: idempotencyKey }))
      .rejects.toThrow('unavailable');
    await expect(service.decideChoice(personalScope, choiceId, {
      option_id: optionId, expected_version: 2, choice_digest: 'b'.repeat(64), idempotency_key: idempotencyKey,
    })).rejects.toThrow('unavailable');
  });

  it('同一snapshotから投影された公開choiceだけをmessagesで返す', async () => {
    const dependencies = fakeDependencies();
    const service = createService(dependencies);
    const result = await service.messages(organizationScope, chatId, { limit: 20, cursor: null });
    expect(result.choice_cards).toEqual([publicChoice]);
    expect(result.choice_cards[0]?.options[0]).not.toHaveProperty('value');
    expect(dependencies.legacy.episodeMessagesWithChoiceCards)
      .toHaveBeenCalledWith(organizationScope, chatId, { limit: 20, cursor: null });
  });

  it('choice_detailsを明示した場合だけ各カードを保存元messageと安全な回答状態へ紐付ける', async () => {
    // Design: old APK cards stay byte-shape compatible; the opt-in projection
    // carries only durable public identifiers, never stored command/reply values.
    const dependencies = fakeDependencies();
    const secondMessageId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const secondChoiceId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    dependencies.legacy.episodeMessagesWithChoiceCards.mockResolvedValue({
      ...messagesResponse(),
      messages: [publicMessage, { ...publicMessage, id: secondMessageId, sequence: 2 }],
      choice_cards: [
        { ...publicChoice, message_id: messageId, answered: true, selected_option_id: optionId },
        { ...publicChoice, id: secondChoiceId, message_id: secondMessageId, answered: true },
      ],
    });
    const result = await createService(dependencies).messages(organizationScope, chatId, { limit: 20, cursor: null, choiceDetails: true });
    expect(result.choice_cards).toEqual([
      { ...publicChoice, message_id: messageId, answered: true, selected_option_id: optionId },
      { ...publicChoice, id: secondChoiceId, message_id: secondMessageId, answered: true },
    ]);
    expect(JSON.stringify(result)).not.toContain('hidden-command');
  });

  it('choice_detailsを省略した場合は既存カード形状を完全に維持する', async () => {
    const result = await createService(fakeDependencies()).messages(personalScope, chatId, { limit: 20, cursor: null, choiceDetails: false });
    expect(result.choice_cards).toEqual([publicChoice]);
    expect(result.choice_cards[0]).not.toHaveProperty('message_id');
    expect(result.choice_cards[0]).not.toHaveProperty('answered');
  });

  it('内部choice valueが混ざったprojectionは公開せず拒否する', async () => {
    const dependencies = fakeDependencies();
    dependencies.legacy.episodeMessagesWithChoiceCards.mockResolvedValue({
      ...messagesResponse(),
      choice_cards: [{ ...publicChoice, options: [
        { ...publicChoice.options[0]!, value: 'hidden-command' }, publicChoice.options[1]!,
      ] }],
    });
    await expect(createService(dependencies).messages(personalScope, chatId, { limit: 20, cursor: null }))
      .rejects.toThrow();
  });

  it('送信はbusy拒否付きlegacy Orihime境界を使う', async () => {
    const dependencies = fakeDependencies();
    const order: string[] = [];
    dependencies.budget.ensure.mockImplementation(async () => { order.push('ensure'); return snapshot(35_000_000n, personalScope); });
    dependencies.legacy.sendOrihime.mockImplementation(async () => { order.push('send'); return { message: publicMessage, run: publicRun }; });
    const input = { client_request_id: idempotencyKey, text: '続きを直して', attachment_ids: [] };
    await expect(createService(dependencies).send(personalScope, chatId, input))
      .resolves.toEqual({ message: publicMessage, run: publicRun });
    expect(dependencies.legacy.sendOrihime).toHaveBeenCalledWith(personalScope, chatId, input, 1);
    expect(order).toEqual(['ensure', 'send']);
  });

  it('choice decisionを永続runへ適用し、legacy mapperで公開runへ変換する', async () => {
    const dependencies = fakeDependencies();
    const decision = { option_id: optionId, expected_version: 2,
      choice_digest: 'b'.repeat(64), idempotency_key: idempotencyKey };
    await expect(createService(dependencies).decideChoice(organizationScope, choiceId, decision)).resolves.toEqual(publicRun);
    expect(dependencies.choices.decide).toHaveBeenCalledWith(organizationScope, {
      choiceId, optionId, expectedVersion: 2, digest: 'b'.repeat(64), idempotencyKey,
    });
    expect(dependencies.legacy.getRun).toHaveBeenCalledWith(organizationScope, runId);
  });

  it('候補以外の自由回答の場合に新しい依頼を作らず同じ選択待ちrunへ返す', async () => {
    const dependencies = fakeDependencies();
    await expect(createService(dependencies).replyToChoice(personalScope, choiceId, {
      text: '両方の案を合わせて静かな結末にしたい', expected_version: 2,
      choice_digest: 'b'.repeat(64), idempotency_key: idempotencyKey,
    })).resolves.toEqual(publicRun);
    expect(dependencies.choices.decide).toHaveBeenCalledWith(personalScope, {
      choiceId, replyText: '両方の案を合わせて静かな結末にしたい', expectedVersion: 2,
      digest: 'b'.repeat(64), idempotencyKey,
    });
    expect(dependencies.legacy.getRun).toHaveBeenCalledWith(personalScope, runId);
    expect(dependencies.legacy.sendOrihime).not.toHaveBeenCalled();
  });

  it('既存残高をreadし、100%上限とcarryを分けてbigintを公開しない', async () => {
    const dependencies = fakeDependencies();
    dependencies.budget.readBalance.mockResolvedValue(snapshot(77_000_000n, personalScope));
    dependencies.wallet.availableLyraCredits.mockResolvedValue(23);
    dependencies.wallet.permissions.mockResolvedValue({ canManageSettings: true, canCharge: false });
    const result = await createService(dependencies).readBalance(personalScope);
    expect(result).toEqual({ balance_percent: 100, carry_percent: 10, auto_charge_enabled: true,
      available_lyra_credits: 23, credits_per_full_charge: 10, percent_per_credit: 10,
      can_manage_settings: true, can_charge: false });
    expect(dependencies.budget.readBalance).toHaveBeenCalledOnce();
    expect(dependencies.budget.ensure).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('MicroJpy');
  });

  it('残高accountがない初回readだけidempotent ensureで50%を作る', async () => {
    const dependencies = fakeDependencies();
    dependencies.budget.readBalance.mockRejectedValue(new NotFoundError('missing'));
    dependencies.budget.ensure.mockResolvedValue(snapshot(35_000_000n, personalScope));
    await expect(createService(dependencies).readBalance(personalScope)).resolves.toMatchObject({
      balance_percent: 50, carry_percent: 0, auto_charge_enabled: true,
    });
    expect(dependencies.budget.readBalance).toHaveBeenCalledWith(personalScope);
    expect(dependencies.budget.ensure).toHaveBeenCalledWith(personalScope, 1);
  });

  it('設定更新はgenerate認可のensureを混ぜずcanonical冪等keyをそのまま渡す', async () => {
    const dependencies = fakeDependencies();
    const result = await createService(dependencies).updateSettings(personalScope, {
      auto_charge_enabled: false, idempotency_key: idempotencyKey,
    });
    expect(dependencies.budget.ensure).not.toHaveBeenCalled();
    expect(dependencies.budget.updateAutoCharge).toHaveBeenCalledWith(personalScope, false, idempotencyKey, 1);
    expect(result.auto_charge_enabled).toBe(true);
  });

  it('オートチャージを有効にした場合だけ補充待ちの依頼を再開する', async () => {
    const dependencies = fakeDependencies();
    dependencies.resumeBudgetWaits = vi.fn();
    const service = createService(dependencies);
    await service.updateSettings(personalScope, { auto_charge_enabled: false, idempotency_key: idempotencyKey });
    expect(dependencies.resumeBudgetWaits).not.toHaveBeenCalled();
    await service.updateSettings(personalScope, { auto_charge_enabled: true, idempotency_key: idempotencyKey });
    expect(dependencies.resumeBudgetWaits).toHaveBeenCalledWith(personalScope);
    expect(dependencies.resumeBudgetWaits).not.toHaveBeenCalledWith(personalScope, { includeBudgetLimit: true });
  });

  it('充電成功後だけbudget waitを再開し、同じscopeと冪等keyを保つ', async () => {
    const order: string[] = [];
    const dependencies = fakeDependencies();
    dependencies.budget.charge.mockImplementation(async () => { order.push('charge'); return snapshot(42_000_000n, organizationScope); });
    dependencies.resumeBudgetWaits = vi.fn(async () => { order.push('resume'); });
    await createService(dependencies).charge(organizationScope, { credits: 1, idempotency_key: idempotencyKey });
    expect(dependencies.budget.charge).toHaveBeenCalledWith(organizationScope,
      { credits: 1, idempotencyKey, reason: 'manual' }, 1);
    expect(dependencies.resumeBudgetWaits).toHaveBeenCalledWith(organizationScope, { includeBudgetLimit: true });
    expect(order).toEqual(['charge', 'resume']);
  });

  it('充電失敗時はbudget waitを再開しない', async () => {
    const dependencies = fakeDependencies();
    dependencies.budget.charge.mockRejectedValue(new Error('credit debit failed'));
    dependencies.resumeBudgetWaits = vi.fn();
    await expect(createService(dependencies).charge(personalScope, {
      credits: 1, idempotency_key: idempotencyKey,
    })).rejects.toThrow('credit debit failed');
    expect(dependencies.resumeBudgetWaits).not.toHaveBeenCalled();
  });

  it('再開callback失敗後のretryでも同じ充電冪等keyを維持する', async () => {
    const dependencies = fakeDependencies();
    dependencies.resumeBudgetWaits = vi.fn()
      .mockRejectedValueOnce(new Error('resume failed'))
      .mockResolvedValueOnce(undefined);
    const service = createService(dependencies);
    const request = { credits: 1, idempotency_key: idempotencyKey };
    await expect(service.charge(personalScope, request)).rejects.toThrow('resume failed');
    await expect(service.charge(personalScope, request)).resolves.toMatchObject({ balance_percent: 60 });
    expect(dependencies.budget.charge).toHaveBeenNthCalledWith(1, personalScope,
      { credits: 1, idempotencyKey, reason: 'manual' }, 1);
    expect(dependencies.budget.charge).toHaveBeenNthCalledWith(2, personalScope,
      { credits: 1, idempotencyKey, reason: 'manual' }, 1);
  });

  it('budget snapshotが別billing scopeなら残高を公開しない', async () => {
    const dependencies = fakeDependencies();
    dependencies.budget.readBalance.mockResolvedValue(snapshot(35_000_000n, organizationScope));
    await expect(createService(dependencies).readBalance(personalScope)).rejects.toThrow('scope mismatch');
    expect(dependencies.wallet.availableLyraCredits).not.toHaveBeenCalled();
  });
});

function createService(dependencies: OrihimeApplicationDependencies): OrihimeApplicationService {
  return new OrihimeApplicationService(dependencies, {
    costCapPerCreditMicroJpy: 7_000_000n, enabled: true, drainEnabled: false, budgetPolicyV2Available: true,
  });
}

function messagesResponse() {
  return { chat: publicChat, messages: [publicMessage], runs: [publicRun], artifacts: [],
    next_cursor: null, choice_cards: [publicChoice] };
}

function rawRun(): AgentRunRecord {
  return {
    id: runId, chatId, requestMessageId: messageId, actorUserId, organizationId: null,
    status: 'waiting_user', waitReason: 'clarification', stateVersion: 2, processingToken: null,
    leaseExpiresAt: null, cancelRequestedAt: null, cancelRequestedBy: null, partialInfo: {}, errorCode: null,
    createdAt: new Date(now), updatedAt: new Date(now), completedAt: null,
  };
}

function snapshot(availableMicroJpy: bigint, scope: typeof personalScope | typeof organizationScope): OrihimeBudgetSnapshot {
  return {
    accountId: choiceId, actorUserId: scope.actorUserId, organizationId: scope.organizationId,
    autoCharge: true, availableMicroJpy, reservedMicroJpy: 0n, paidAvailableMicroJpy: 0n,
    promotionalAvailableMicroJpy: availableMicroJpy, heldMicroJpy: 0n,
    availableCreditMicrounits: availableMicroJpy * 1_000_000n / 7_000_000n, version: 1,
  };
}

function fakeDependencies(): OrihimeApplicationDependencies & {
  legacy: { resolve: ReturnType<typeof vi.fn>; resetEpisodeChat: ReturnType<typeof vi.fn>;
    episodeMessagesWithChoiceCards: ReturnType<typeof vi.fn>;
    sendOrihime: ReturnType<typeof vi.fn>; getRun: ReturnType<typeof vi.fn> };
  choices: { decide: ReturnType<typeof vi.fn> };
  budget: { ensure: ReturnType<typeof vi.fn>; readBalance: ReturnType<typeof vi.fn>;
    updateAutoCharge: ReturnType<typeof vi.fn>; charge: ReturnType<typeof vi.fn> };
  wallet: { availableLyraCredits: ReturnType<typeof vi.fn>; permissions: ReturnType<typeof vi.fn> };
} {
  return {
    legacy: {
      resolve: vi.fn(async () => publicChat),
      resetEpisodeChat: vi.fn(async () => publicChat),
      episodeMessagesWithChoiceCards: vi.fn(async () => messagesResponse()),
      sendOrihime: vi.fn(async () => ({ message: publicMessage, run: publicRun })),
      getRun: vi.fn(async () => publicRun),
    },
    choices: { decide: vi.fn(async () => ({ run: rawRun(), replayed: false })) },
    budget: {
      ensure: vi.fn(async () => snapshot(35_000_000n, personalScope)),
      readBalance: vi.fn(async () => snapshot(35_000_000n, personalScope)),
      updateAutoCharge: vi.fn(async () => snapshot(35_000_000n, personalScope)),
      charge: vi.fn(async () => snapshot(42_000_000n, personalScope)),
    },
    wallet: {
      availableLyraCredits: vi.fn(async () => 12),
      permissions: vi.fn(async () => ({ canManageSettings: true, canCharge: true })),
    },
  };
}
