import { useQuery } from '@tanstack/react-query';
import { generationAffordability } from '@/domain/generationAffordability';
import { useAppState } from '@/state/appState';

export function useGenerationAffordability(quoteId: string | null, amount: number, visible: boolean): { status: 'checking' | 'insufficient' | 'ready'; failed: boolean; retry: () => void } {
  const { api, sessionKey, selection } = useAppState();
  const organizationId = selection.organizationId;
  const balance = useQuery({
    queryKey: ['generation-review-balance', sessionKey, organizationId, quoteId],
    enabled: visible && quoteId !== null,
    queryFn: async () => {
      const snapshot = organizationId === null ? await api.getBalance() : await api.getOrganizationCreditBalance(organizationId);
      return { total_credits: snapshot.total_credits, paid_generation_blocked: snapshot.paid_generation_blocked };
    },
    staleTime: 0,
  });
  return { status: generationAffordability(amount, balance.data), failed: balance.isError, retry: () => { void balance.refetch(); } };
}
