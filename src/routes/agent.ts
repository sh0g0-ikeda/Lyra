import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import {
  AGENT_DEFAULT_SELF_REGENERATIONS, AGENT_MAX_UPLOAD_BYTES,
  agentAdoptCandidateSchema, agentCapabilitiesSchema, agentIdempotentRequestSchema,
  agentMessageReceiptSchema, agentMessagesResponseSchema, agentProposalDecisionSchema,
  agentResolveChatSchema, agentRunSchema, agentSettingsRequestSchema, agentUndoConfirmSchema,
  agentUndoPreviewSchema, agentUploadImageSchema, agentArtifactSchema, agentChatSchema,
  agentSendMessageSchema,
} from '../../packages/api-contract/src/workAgent.js';
import { NotFoundError, ValidationError } from '../domain/errors/index.js';
import type { OrganizationServicePort } from '../services/organization/OrganizationService.js';
import type { AgentApplicationPort } from '../services/agent/AgentApplicationPort.js';
import type { OrihimeApplicationPort } from '../services/agent/OrihimeApplicationPort.js';
import type { AppEnv } from '../types/app.js';
import { formatZodValidationError } from '../lib/validationErrorFormatter.js';
import { parseOptionalOrganizationId, requireOrganizationCapability } from './organizationRouteHelpers.js';
import { assertMobileResponseContract } from './mobileResponseContract.js';
import { readJsonBody, REQUEST_BODY_LIMITS } from './requestBody.js';
import { createOrihimeRoutes } from './orihime.js';

const idSchema = z.string().uuid();
const messageQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(100), cursor: z.string().regex(/^\d+$/u).max(256).nullable().default(null) }).strict();

export interface AgentRouteDependencies {
  authMiddleware: MiddlewareHandler<AppEnv>;
  rateLimitMiddleware: MiddlewareHandler<AppEnv>;
  service?: AgentApplicationPort;
  orihime?: OrihimeApplicationPort;
  organizationService?: OrganizationServicePort;
}

export function createAgentRoutes(dependencies: AgentRouteDependencies): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', dependencies.authMiddleware);
  app.use('*', dependencies.rateLimitMiddleware);
  app.get('/capabilities', (c) => c.json(assertMobileResponseContract(agentCapabilitiesSchema, dependencies.service?.capabilities() ?? { enabled: false, contract_version: 1, max_self_regenerations: AGENT_DEFAULT_SELF_REGENERATIONS, max_upload_bytes: AGENT_MAX_UPLOAD_BYTES })));
  app.put('/chats/resolve', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentResolveChatSchema, await bodyJson(c, 'Agent chat resolve')); return c.json(assertMobileResponseContract(z.object({ chat: agentChatSchema }).strict(), { chat: await service(dependencies).resolve(scope, body.scope) })); });
  app.get('/chats/:id/messages', async (c) => { const scope = await actorScope(c, dependencies); const query = parse(messageQuerySchema, { limit: c.req.query('limit'), cursor: c.req.query('cursor') ?? null }); return c.json(assertMobileResponseContract(agentMessagesResponseSchema, await service(dependencies).messages(scope, id(c.req.param('id')), query))); });
  app.post('/chats/:id/messages', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentSendMessageSchema, await bodyJson(c, 'Agent message')); return c.json(assertMobileResponseContract(agentMessageReceiptSchema, await service(dependencies).send(scope, id(c.req.param('id')), body)), 202); });
  app.get('/runs/:id', async (c) => { const scope = await actorScope(c, dependencies); return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(), { run: await service(dependencies).getRun(scope, id(c.req.param('id'))) })); });
  app.post('/proposals/:id/decision', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentProposalDecisionSchema, await bodyJson(c, 'Agent proposal decision')); return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(), { run: await service(dependencies).decide(scope, id(c.req.param('id')), body) })); });
  app.post('/runs/:id/cancel', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentIdempotentRequestSchema, await bodyJson(c, 'Agent run cancellation')); return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(), { run: await service(dependencies).cancel(scope, id(c.req.param('id')), body.idempotency_key) })); });
  app.post('/candidates/:id/adopt', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentAdoptCandidateSchema, await bodyJson(c, 'Agent candidate adoption')); return c.json(assertMobileResponseContract(z.object({ artifact: agentArtifactSchema }).strict(), { artifact: await service(dependencies).adopt(scope, id(c.req.param('id')), body) })); });
  app.post('/runs/:id/undo-preview', async (c) => { const scope = await actorScope(c, dependencies); parse(agentIdempotentRequestSchema, await bodyJson(c, 'Agent undo preview')); return c.json(assertMobileResponseContract(agentUndoPreviewSchema, await service(dependencies).previewUndo(scope, id(c.req.param('id'))))); });
  app.post('/undos/:id/confirm', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentUndoConfirmSchema, await bodyJson(c, 'Agent undo confirmation')); return c.json(assertMobileResponseContract(z.object({ run: agentRunSchema }).strict(), { run: await service(dependencies).confirmUndo(scope, id(c.req.param('id')), body) })); });
  app.post('/chats/:id/attachments', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentUploadImageSchema, await readJsonBody(c, { maxBytes: REQUEST_BODY_LIMITS.ENTITY_IMPORT_JSON_BYTES, description: 'Agent image attachment' })); return c.json(assertMobileResponseContract(z.object({ artifact: agentArtifactSchema }).strict(), { artifact: await service(dependencies).upload(scope, id(c.req.param('id')), body) })); });
  app.post('/chats/:id/settings', async (c) => { const scope = await actorScope(c, dependencies); const body = parse(agentSettingsRequestSchema, await bodyJson(c, 'Agent settings')); return c.json(assertMobileResponseContract(agentMessageReceiptSchema, await service(dependencies).settings(scope, id(c.req.param('id')), body)), 202); });
  app.route('/', createOrihimeRoutes(dependencies));
  return app;
}

async function actorScope(c: Parameters<MiddlewareHandler<AppEnv>>[0], dependencies: AgentRouteDependencies): Promise<{ actorUserId: string; organizationId: string | null }> { service(dependencies); const organizationId = parseOptionalOrganizationId(c); await requireOrganizationCapability(c, dependencies, organizationId, 'edit_work'); return { actorUserId: c.get('user').id, organizationId }; }
async function bodyJson(c: Parameters<MiddlewareHandler<AppEnv>>[0], description: string): Promise<unknown> { return readJsonBody(c, { maxBytes: REQUEST_BODY_LIMITS.STORY_JSON_BYTES, description }); }
function service(dependencies: AgentRouteDependencies): AgentApplicationPort { if (dependencies.service === undefined) throw new NotFoundError('Agent feature is unavailable'); return dependencies.service; }
function id(value: string): string { return parse(idSchema, value); }
function parse<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new ValidationError(formatZodValidationError(parsed.error)); return parsed.data; }
