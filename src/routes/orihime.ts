import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  orihimeBalanceResponseSchema, orihimeCapabilitiesSchema, orihimeChargeRequestSchema,
  orihimeChoiceDecisionSchema, orihimeMessagesResponseSchema, orihimeSettingsRequestSchema,
  orihimeBalanceV2ResponseSchema, orihimeChargeV2RequestSchema,
  orihimeChoiceReplySchema,
  orihimeChatResetRequestSchema, orihimeChatResetResponseSchema,
} from '../../packages/api-contract/src/orihime.js';
import { AGENT_MAX_UPLOAD_BYTES, agentChatSchema, agentMessageReceiptSchema, agentRunSchema, agentSendMessageSchema } from '../../packages/api-contract/src/workAgent.js';
import { NotFoundError, ValidationError } from '../domain/errors/index.js';
import { formatZodValidationError } from '../lib/validationErrorFormatter.js';
import type { AgentActorScope } from '../services/agent/AgentRepository.js';
import type { OrihimeApplicationPort } from '../services/agent/OrihimeApplicationPort.js';
import type { AppEnv } from '../types/app.js';
import type { AgentRouteDependencies } from './agent.js';
import { assertMobileResponseContract } from './mobileResponseContract.js';
import { parseOptionalOrganizationId, requireOrganizationCapability } from './organizationRouteHelpers.js';
import { readJsonBody, REQUEST_BODY_LIMITS } from './requestBody.js';

const identifier = z.string().uuid();
const budgetPolicySchema = z.enum(['1', '2']).default('1');
const resolveSchema = z.object({ scope: z.object({ type: z.literal('episode'), id: identifier }).strict() }).strict();
const messageQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(100), cursor: z.string().regex(/^\d+$/u).max(256).nullable().default(null),
  choice_details: z.literal('1').optional().transform((value) => value === '1') }).strict();

/** Mounted after the parent agent router's authentication/rate-limit middleware. */
export function createOrihimeRoutes(dependencies: AgentRouteDependencies): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/v2/capabilities', (c) => c.json(assertMobileResponseContract(orihimeCapabilitiesSchema,
    dependencies.orihime?.capabilities() ?? { enabled: false, contract_version: 2, max_self_regenerations: 2, max_upload_bytes: AGENT_MAX_UPLOAD_BYTES })));
  app.put('/v2/chats/resolve', async (c) => {
    const scope = await actorScope(c, dependencies); const input = parse(resolveSchema, await body(c));
    return c.json(assertMobileResponseContract(z.object({ chat: agentChatSchema }).strict(), { chat: await service(dependencies).resolve(scope, input.scope) }));
  });
  app.get('/v2/chats/:id/messages', async (c) => {
    const scope = await actorScope(c, dependencies);
    const query = parse(messageQuerySchema, { limit: c.req.query('limit'), cursor: c.req.query('cursor') ?? null, choice_details: c.req.query('choice_details') });
    return c.json(assertMobileResponseContract(orihimeMessagesResponseSchema, await service(dependencies).messages(scope, parse(identifier, c.req.param('id')), {
      limit: query.limit, cursor: query.cursor, choiceDetails: query.choice_details,
    })));
  });
  app.post('/v2/chats/:id/reset', async (c) => {
    const scope = await actorScope(c, dependencies, 'edit_work');
    const input = parse(orihimeChatResetRequestSchema, await body(c));
    return c.json(assertMobileResponseContract(orihimeChatResetResponseSchema,
      { chat: await service(dependencies).reset(scope, parse(identifier, c.req.param('id')), input) }));
  });
  app.post('/v2/chats/:id/messages', async (c) => {
    const scope = await actorScope(c, dependencies); const input = parse(agentSendMessageSchema, await body(c));
    return c.json(assertMobileResponseContract(agentMessageReceiptSchema, await service(dependencies).send(scope, parse(identifier, c.req.param('id')), input, budgetPolicy(c))), 202);
  });
  app.post('/v2/choices/:id/decision', async (c) => {
    const scope = await actorScope(c, dependencies); const input = parse(orihimeChoiceDecisionSchema, await body(c));
    return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(), { run: await service(dependencies).decideChoice(scope, parse(identifier, c.req.param('id')), input) }));
  });
  app.get('/orihime/balance', async (c) => {
    const scope = await actorScope(c, dependencies);
    const version = budgetPolicy(c);
    return c.json(assertMobileResponseContract(version === 2 ? orihimeBalanceV2ResponseSchema : orihimeBalanceResponseSchema,
      { balance: await service(dependencies).readBalance(scope, version) }));
  });
  app.post('/v2/choices/:id/reply', async (c) => {
    const scope = await actorScope(c, dependencies);
    const input = parse(orihimeChoiceReplySchema, await body(c));
    return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(),
      { run: await service(dependencies).replyToChoice(scope, parse(identifier, c.req.param('id')), input) }));
  });
  app.put('/orihime/settings', async (c) => {
    const scope = await actorScope(c, dependencies, 'manage_billing'); const input = parse(orihimeSettingsRequestSchema, await body(c));
    const version = budgetPolicy(c);
    return c.json(assertMobileResponseContract(version === 2 ? orihimeBalanceV2ResponseSchema : orihimeBalanceResponseSchema,
      { balance: await service(dependencies).updateSettings(scope, input, version) }));
  });
  app.post('/orihime/charge', async (c) => {
    const scope = await actorScope(c, dependencies, 'generate'); const version = budgetPolicy(c);
    const input = parse(version === 2 ? orihimeChargeV2RequestSchema : orihimeChargeRequestSchema, await body(c));
    return c.json(assertMobileResponseContract(version === 2 ? orihimeBalanceV2ResponseSchema : orihimeBalanceResponseSchema,
      { balance: await service(dependencies).charge(scope, input, version) }));
  });
  return app;
}

function budgetPolicy(c: Context<AppEnv>): 1 | 2 {
  return parse(budgetPolicySchema, c.req.query('budget_policy')) === '2' ? 2 : 1;
}

async function actorScope(c: Context<AppEnv>, dependencies: AgentRouteDependencies,
  capability: 'edit_work' | 'generate' | 'manage_billing' = 'edit_work'): Promise<AgentActorScope> {
  service(dependencies);
  const organizationId = parseOptionalOrganizationId(c);
  await requireOrganizationCapability(c, dependencies, organizationId, capability);
  return { actorUserId: c.get('user').id, organizationId };
}
function service(dependencies: AgentRouteDependencies): OrihimeApplicationPort {
  if (dependencies.orihime === undefined) throw new NotFoundError('Orihime feature is unavailable');
  return dependencies.orihime;
}
async function body(c: Context<AppEnv>): Promise<unknown> {
  return readJsonBody(c, { maxBytes: REQUEST_BODY_LIMITS.STORY_JSON_BYTES, description: 'Orihime request' });
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(formatZodValidationError(parsed.error));
  return parsed.data;
}
