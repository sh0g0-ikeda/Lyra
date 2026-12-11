export type GenerationJobPreclaimRetryCode = 'db_serialization' | 'db_deadlock' | 'db_lock_unavailable';

export const AGENT_PRECLAIM_RETRY_VISIBILITY_TIMEOUT_SECONDS = 15;

export class GenerationJobPreclaimRetryError extends Error {
  public readonly phase = 'preclaim';
  public constructor(public readonly safeCode: GenerationJobPreclaimRetryCode) {
    super(`Generation job claim retry: ${safeCode}`);
    this.name = 'GenerationJobPreclaimRetryError';
  }
}

export async function claimGenerationJobWithRetry<T>(claim: () => Promise<T>): Promise<T> {
  try { return await claim(); }
  catch (error) {
    const safeCode = classifyPreclaimRetry(error);
    if (safeCode === null) throw error;
    throw new GenerationJobPreclaimRetryError(safeCode);
  }
}

function classifyPreclaimRetry(error: unknown): GenerationJobPreclaimRetryCode | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string') return null;
  if (code === '40001') return 'db_serialization';
  if (code === '40P01') return 'db_deadlock';
  if (code === '55P03') return 'db_lock_unavailable';
  return null;
}
