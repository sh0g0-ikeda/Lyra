import { ConflictError } from '../../domain/errors/index.js';

/** Cancellation remains non-terminal while an already-admitted job settles. */
export class AgentCancellationSettlementPendingError extends ConflictError {
  public constructor() {
    super('Agent generation cancellation settlement is pending');
  }
}
