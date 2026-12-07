export function generationAffordability(required: number, balance: { total_credits: number; paid_generation_blocked?: boolean } | null | undefined): 'checking' | 'insufficient' | 'ready' {
  if (balance == null || !Number.isFinite(balance.total_credits)) return 'checking';
  return balance.paid_generation_blocked === true || balance.total_credits < required ? 'insufficient' : 'ready';
}
