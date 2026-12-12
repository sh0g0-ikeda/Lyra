import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentImageWake } from '../../../../src/infrastructure/agent/AgentImageWake.js';
import { AgentGenerationPricingService } from '../../../../src/services/agent/AgentGenerationPricingService.js';

describe('専用画像ワーカーの予熱', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it('本番専用キューの生成提案と配送で同じ非個人メトリックだけを通知する', async () => {
    const log = vi.spyOn(console,'info').mockImplementation(() => undefined);
    const wake = createAgentImageWake('https://sqs.ap-northeast-1.amazonaws.com/452284481392/lyra-prod-agent-generation');
    expect(wake).not.toBeNull();
    const price = new AgentGenerationPricingService({previewAgent: () => ({amountCredits:3})},
      { count: async () => 1 }, {quote: async () => ({amountCredits:0})}, 'model', wake);
    const input = (operation: string): Parameters<typeof price.quote>[0] => ({
      command:{ operation },scope:{},baseRevision:'private-revision',
    } as Parameters<typeof price.quote>[0]);
    await price.quote(input('update_page'));
    expect(log).not.toHaveBeenCalled();
    for (const op of ['generate_page', 'generate_reference']) {
      expect(await price.quote(input(op))).toEqual({ amountCredits:3, generationTerms:{imageModel:'model',amountCredits:3} });
    }
    await wake!.requestWarm();
    expect(log).toHaveBeenCalledTimes(3);
    for (const [entry] of log.mock.calls) {
      expect(JSON.parse(String(entry))).toEqual({ Warm:1,_aws:{Timestamp:expect.any(Number),CloudWatchMetrics:[
        {Namespace:'Lyra/Prod/AgentGeneration',Dimensions:[[]],Metrics:[{Name:'Warm',Unit:'Count',StorageResolution:1}]},
      ]}});
    }
  });
  it('通常キューと検証環境は本番の台数を変更しない', () => {
    expect(createAgentImageWake('https://sqs.ap-northeast-1.amazonaws.com/000000000000/lyra-prod-agent-generation')).toBeNull();
    expect(createAgentImageWake('https://sqs.ap-northeast-1.amazonaws.com/452284481392/lyra-prod-generation')).toBeNull();
  });
});
