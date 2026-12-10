import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { PrimaryButton } from '@/components/PrimaryButton';
import { colors, radius, spacing } from '@/constants/theme';
import type { AgentDownloadCard } from '@/lib/agentApi';
import { downloadAuthenticatedFile } from '@/lib/download';
import { useAppState } from '@/state/appState';

export function AgentDownloadCards({ downloads }: { downloads: AgentDownloadCard[] }): React.JSX.Element | null {
  const { tokens, selection } = useAppState();
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  if (downloads.length === 0) return null;
  const download = async (card: AgentDownloadCard): Promise<void> => {
    if (pending.current.has(card.id)) return;
    pending.current.add(card.id); setBusy(new Set(pending.current)); setError(null);
    try {
      const query = selection.organizationId === null ? '' : `?organization_id=${encodeURIComponent(selection.organizationId)}`;
      await downloadAuthenticatedFile({ path: `/api/exports/${encodeURIComponent(card.job_id)}/download${query}`,
        filename: card.filename, mimeType: card.format === 'pdf' ? 'application/pdf' : 'application/zip', tokens });
    } catch { setError('保存できませんでした。通信状況を確認して、もう一度お試しください。'); }
    finally { pending.current.delete(card.id); setBusy(new Set(pending.current)); }
  };
  return <View style={styles.list}>
    {downloads.map((card) => <View key={card.id} style={styles.card}>
      <Text style={styles.filename}>{card.filename}</Text>
      <PrimaryButton label={`${card.format.toUpperCase()}を保存・共有`} onPress={() => void download(card)} disabled={busy.has(card.id)} />
    </View>)}
    {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}
const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  card: { padding: spacing.sm, backgroundColor: colors.surfaceRaised, borderColor: colors.border,
    borderWidth: 1, borderRadius: radius.md, gap: spacing.sm },
  filename: { color: colors.ink, fontSize: 14 },
  error: { color: colors.ink, fontSize: 12, lineHeight: 18 },
});
