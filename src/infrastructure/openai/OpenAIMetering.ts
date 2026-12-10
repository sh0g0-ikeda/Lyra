import { AsyncLocalStorage } from 'node:async_hooks';

export interface OpenAIMeteringReservation { id: string; effectiveMaxOutputTokens?: number }
export interface OpenAIMeteredRequestOptions { minimumOutputTokens?: number }
export interface OpenAIMeteredResponse { body: unknown; requestId: string | null }
export interface OpenAIMeteringPort {
  replay?(input: { callId: string; request: Readonly<Record<string, unknown>> }): Promise<OpenAIMeteredResponse | null>;
  reserve(input: {
    callId: string;
    attempt: number;
    request: Readonly<Record<string, unknown>>;
    countInputTokens: () => Promise<number>;
    minimumOutputTokens?: number;
  }): Promise<OpenAIMeteringReservation>;
  settle(reservation: OpenAIMeteringReservation, result: { body: unknown; requestId: string | null }): Promise<void>;
  release(reservation: OpenAIMeteringReservation, result: { status: number }): Promise<void>;
  hold(reservation: OpenAIMeteringReservation, result: {
    reason: 'transport' | 'http' | 'invalid_response' | 'settlement';
    status?: number;
    requestId: string | null;
  }): Promise<void>;
}

// Only server-owned execution can enter this context. Ordinary editor/provider
// callers remain unmetered; concurrent runs cannot borrow another actor's budget.
const execution = new AsyncLocalStorage<OpenAIMeteringPort>();

export function withOpenAIMetering<T>(meter: OpenAIMeteringPort, work: () => T): T {
  return execution.run(meter, work);
}

export function currentOpenAIMetering(): OpenAIMeteringPort | undefined {
  return execution.getStore();
}
