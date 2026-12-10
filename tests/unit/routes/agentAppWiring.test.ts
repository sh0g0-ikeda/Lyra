import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';

describe('agent APIのapp接続', () => {
  it('既定OFFでも認証済みcapabilitiesが返り旧schemaへのagent照会を行わない', async () => {
    const app=createApp({enableDevAuthBypass:true});
    const response=await app.request('/api/agent/capabilities');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({enabled:false,contract_version:1});
    expect((await app.request('/api/agent/runs/11111111-1111-4111-8111-111111111111')).status).toBe(404);
  });
});
