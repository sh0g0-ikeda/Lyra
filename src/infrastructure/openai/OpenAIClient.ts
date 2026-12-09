import { OrihimeOutputIncompleteError } from '../../domain/agent/OrihimeBudget.js';
import type { OpenAIMeteredRequestOptions } from './OpenAIMetering.js';
import { randomUUID } from 'node:crypto';
import { ConfigurationError } from '../../domain/errors/index.js';
import { sanitizeExternalErrorMessage } from '../../lib/errorSanitizer.js';
import { currentOpenAIMetering, type OpenAIMeteringPort } from './OpenAIMetering.js';

export interface OpenAIClientOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  fetchFn?: typeof fetch;
  maxRetries?: number;
}

export interface OpenAIResponse<TBody> {
  body: TBody;
  requestId: string | null;
}

interface OpenAIErrorDetails {
  message: string;
  code: string | null;
}

type MeteredAttemptResult =
  | { ok: true; body: unknown; invalidBody: boolean; requestId: string | null }
  | { ok: false; status: number; error: OpenAIErrorDetails; requestId: string | null };

export class OpenAIClient {
  private readonly fetchFn: typeof fetch;
  private readonly maxRetries: number;

  public constructor(private readonly options: OpenAIClientOptions) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.maxRetries = options.maxRetries ?? 3;
  }

  public async postJson<TBody>(
    path: string,
    body: Record<string, unknown>,
    meteringOptions: OpenAIMeteredRequestOptions = {},
  ): Promise<OpenAIResponse<TBody>> {
    const meter = currentOpenAIMetering();
    if (meter !== undefined && path.replace(/^\/+|\/+$/gu, '') === 'responses') {
      return this.requestMetered<TBody>(body, meter, meteringOptions);
    }
    return this.request<TBody>(path, () => ({
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }));
  }

  private async requestMetered<TBody>(
    source: Record<string, unknown>, meter: OpenAIMeteringPort, options: OpenAIMeteredRequestOptions,
  ): Promise<OpenAIResponse<TBody>> {
    // Replay binds the immutable logical request. Only the funded output bound
    // may be reduced after reservation; all counted inputs remain identical. Provider responses
    // remain caller-validated; bookkeeping failures must never repeat AI work.
    const serialized = JSON.stringify({ ...source, service_tier: 'default' });
    const request = JSON.parse(serialized) as Record<string, unknown>;
    const callId = randomUUID();
    const replay = await meter.replay?.({ callId, request });
    if (replay !== undefined && replay !== null) {
      assertMeteredOutputComplete(replay.body);
      return { body: replay.body as TBody, requestId: replay.requestId };
    }
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      const reservation = await meter.reserve({ callId, attempt, request,
        countInputTokens: () => this.countInputTokens(request),
        ...(options.minimumOutputTokens === undefined ? {} : { minimumOutputTokens: options.minimumOutputTokens }) });
      const effective = reservation.effectiveMaxOutputTokens;
      if (effective !== undefined && (!Number.isSafeInteger(effective) || effective < (options.minimumOutputTokens ?? Number(request.max_output_tokens))
        || effective > Number(request.max_output_tokens))) {
        await meter.release(reservation, { status: 400 });
        throw new ConfigurationError('Invalid funded OpenAI output limit');
      }
      const fundedPayload = effective === undefined ? serialized : JSON.stringify({ ...request, max_output_tokens: effective });
      let result: MeteredAttemptResult;
      try {
        result = await this.fetchMeteredAttempt(fundedPayload);
      } catch (error) {
        await meter.hold(reservation, { reason: 'transport', requestId: null });
        if (attempt < this.maxRetries && isRetryableError(error)) {
          await sleep(attempt);
          continue;
        }
        if (error instanceof ConfigurationError) throw error;
        if (error instanceof Error && error.name === 'AbortError') throw new ConfigurationError('OpenAI request timed out');
        throw new ConfigurationError(sanitizeExternalErrorMessage(error instanceof Error ? error.message : 'OpenAI request failed'));
      }
      if (!result.ok) {
        if (result.status >= 400 && result.status < 500 && result.status !== 408) {
          await meter.release(reservation, { status: result.status });
        } else {
          await meter.hold(reservation, { reason: 'http', status: result.status, requestId: result.requestId });
        }
        if (attempt < this.maxRetries && isRetryableStatus(result.status, result.error)) {
          await sleep(attempt);
          continue;
        }
        throw new ConfigurationError(result.error.message);
      }
      if (result.invalidBody) {
        await meter.hold(reservation, { reason: 'invalid_response', requestId: result.requestId });
        throw new ConfigurationError('OpenAI returned an invalid response');
      }
      try {
        await meter.settle(reservation, { body: result.body, requestId: result.requestId });
      } catch (error) {
        await meter.hold(reservation, { reason: 'settlement', requestId: result.requestId });
        throw error;
      }
      assertMeteredOutputComplete(result.body);
      return { body: result.body as TBody, requestId: result.requestId };
    }
    throw new ConfigurationError('OpenAI request failed');
  }

  private async countInputTokens(request: Readonly<Record<string, unknown>>): Promise<number> {
    const countRequest: Record<string, unknown> = {};
    for (const key of ['model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls',
      'previous_response_id', 'conversation', 'reasoning', 'text', 'truncation']) {
      if (request[key] !== undefined) countRequest[key] = request[key];
    }
    const result = await this.postJson<{ input_tokens?: unknown }>('/responses/input_tokens', countRequest);
    const tokens = result.body?.input_tokens;
    if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0) {
      throw new ConfigurationError('OpenAI input token count is unavailable');
    }
    return tokens;
  }

  private async fetchMeteredAttempt(body: string): Promise<MeteredAttemptResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const response = await this.fetchFn(buildUrl(this.options.baseUrl, '/responses'), {
        method: 'POST', headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' },
        body, signal: controller.signal,
      });
      const requestId = response.headers.get('x-request-id');
      if (!response.ok) return { ok: false, status: response.status, error: await buildErrorDetails(response), requestId };
      try {
        const parsed: unknown = await response.json();
        return { ok: true, body: parsed, invalidBody: false, requestId };
      } catch {
        return { ok: true, body: null, invalidBody: true, requestId };
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  public async postFormData<TBody>(
    path: string,
    buildFormData: () => FormData,
  ): Promise<OpenAIResponse<TBody>> {
    return this.request<TBody>(path, () => ({
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
      },
      body: buildFormData(),
    }));
  }

  private async request<TBody>(
    path: string,
    buildRequest: () => {
      headers: NonNullable<RequestInit['headers']>;
      body: NonNullable<RequestInit['body']>;
    },
  ): Promise<OpenAIResponse<TBody>> {
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);

      try {
        const request = buildRequest();
        const response = await this.fetchFn(buildUrl(this.options.baseUrl, path), {
          method: 'POST',
          headers: request.headers,
          body: request.body,
          signal: controller.signal,
        });

        if (!response.ok) {
          const errorDetails = await buildErrorDetails(response);
          if (attempt < this.maxRetries && isRetryableStatus(response.status, errorDetails)) {
            await sleep(attempt);
            continue;
          }

          throw new ConfigurationError(errorDetails.message);
        }

        const parsedBody = (await response.json()) as TBody;
        return {
          body: parsedBody,
          requestId: response.headers.get('x-request-id'),
        };
      } catch (error) {
        if (attempt < this.maxRetries && isRetryableError(error)) {
          await sleep(attempt);
          continue;
        }

        if (error instanceof ConfigurationError) {
          throw error;
        }

        if (error instanceof Error && error.name === 'AbortError') {
          throw new ConfigurationError('OpenAI request timed out');
        }

        throw new ConfigurationError(
          sanitizeExternalErrorMessage(error instanceof Error ? error.message : 'OpenAI request failed'),
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new ConfigurationError('OpenAI request failed');
  }
}

async function sleep(attempt: number): Promise<void> {
  const delayMs = 250 * 2 ** (attempt - 1);
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

function buildUrl(baseUrl: string, path: string): string {
  return new URL(path.replace(/^\//u, ''), `${baseUrl.replace(/\/+$/u, '')}/`).toString();
}

async function buildErrorDetails(response: Response): Promise<OpenAIErrorDetails> {
  const fallbackMessage = `OpenAI request failed with status ${response.status}`;

  try {
    const payload = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    const code = typeof payload.error?.code === 'string' ? payload.error.code : null;
    const message = payload.error?.message;
    if (typeof message === 'string' && message.length > 0) {
      return {
        code,
        message: sanitizeExternalErrorMessage(message),
      };
    }
  } catch {
    return {
      code: null,
      message: fallbackMessage,
    };
  }

  return {
    code: null,
    message: sanitizeExternalErrorMessage(fallbackMessage),
  };
}

function isRetryableStatus(status: number, errorDetails: OpenAIErrorDetails): boolean {
  if (status >= 500) {
    return true;
  }

  if (status !== 429) {
    return false;
  }

  return !isQuotaOrBillingError(errorDetails);
}

function isQuotaOrBillingError(errorDetails: OpenAIErrorDetails): boolean {
  const code = errorDetails.code?.toLowerCase() ?? '';
  const message = errorDetails.message.toLowerCase();

  return (
    code.includes('insufficient_quota') ||
    code.includes('billing') ||
    message.includes('insufficient quota') ||
    message.includes('current quota') ||
    message.includes('check your plan') ||
    message.includes('billing details') ||
    message.includes('credit balance')
  );
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof ConfigurationError) {
    return false;
  }

  if (error instanceof Error && error.name === 'AbortError') {
    return false;
  }

  return error instanceof Error;
}

function assertMeteredOutputComplete(body: unknown): void {
  if(typeof body !== 'object' || body === null || !('status' in body) || body.status !== 'incomplete'
    || !('incomplete_details' in body))return;
  const details=body.incomplete_details;
  if(typeof details === 'object' && details !== null && 'reason' in details && details.reason === 'max_output_tokens') {
    // The response has already been durably cached and settled. Replays must
    // stop identically instead of entering compiler repair or a second paid call.
    throw new OrihimeOutputIncompleteError();
  }
}
