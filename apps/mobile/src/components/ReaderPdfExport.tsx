import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { PrimaryButton } from '@/components/PrimaryButton';
import { buildEpisodeExportPayload } from '@/domain/pageExport';
import { downloadAuthenticatedFile } from '@/lib/download';
import { userErrorMessage } from '@/lib/userMessages';
import { useAppState } from '@/state/appState';
import { textStyles } from '@/constants/theme';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

export function ReaderPdfExport({ episodeId }: { episodeId: string }): React.JSX.Element {
  const { sessionKey, selection } = useAppState();
  return <ScopedReaderPdfExport key={JSON.stringify([sessionKey, selection.organizationId, episodeId])} episodeId={episodeId} />;
}

function ScopedReaderPdfExport({ episodeId }: { episodeId: string }): React.JSX.Element {
  const { api, language, selection, sessionKey, tokens } = useAppState();
  const organizationId = selection.organizationId;
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const operationRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const scope = JSON.stringify([sessionKey, organizationId, episodeId]);
  const scopeRef = useRef(scope);
  const request = useRef<{ key: string; payload: ReturnType<typeof buildEpisodeExportPayload>; scope: string } | null>(null);
  const job = useQuery({ queryKey: ['reader-pdf-export', sessionKey, organizationId, episodeId, jobId], enabled: jobId !== null,
    queryFn: () => api.getExportJob(jobId ?? '', organizationId), refetchInterval: query => ['queued', 'processing'].includes(query.state.data?.status ?? '') ? 2000 : false });
  const completed = job.data?.status === 'completed' && job.data.download_ready;
  // The server keeps `completed` for an expired artifact and signals the
  // unavailable download through `download_ready: false`.
  const expired = job.data?.status === 'completed' && !job.data.download_ready;
  const terminal = job.data?.status === 'failed' || job.data?.status === 'canceled' || expired;
  useEffect(() => {
    aliveRef.current = true;
    scopeRef.current = scope;
    return () => { aliveRef.current = false; operationRef.current += 1; };
  }, [scope]);
  const start = async (): Promise<void> => {
    if (busyRef.current) return;
    const operation = ++operationRef.current;
    const isCurrent = (): boolean => aliveRef.current && scopeRef.current === scope && operationRef.current === operation;
    busyRef.current = true; setBusy(true); setError(null);
    try {
      if (completed && jobId !== null) {
        const scope = organizationId === null ? '' : `?organization_id=${encodeURIComponent(organizationId)}`;
        await downloadAuthenticatedFile({ path: `/api/exports/${encodeURIComponent(jobId)}/download${scope}`, filename: 'manga.pdf', mimeType: 'application/pdf', tokens });
        return;
      }
      if (jobId !== null && !terminal) return;
      // A terminal job needs an explicit new export request.  An ambiguous
      // create never enters this branch, so its original idempotency key is
      // retried instead of creating a duplicate job.
      if (terminal) {
        request.current = null;
        if (isCurrent()) setJobId(null);
      }
      if (request.current === null || request.current.scope !== scope) {
        const response = await api.getPages(episodeId, organizationId);
        if (!isCurrent()) return;
        request.current = { key: Crypto.randomUUID(), scope, payload: buildEpisodeExportPayload({ filename: 'manga.pdf', format: 'pdf', mode: 'all', selectedPageIds: [], pages: response.pages.map(page => ({ id: page.id, pageNumber: page.page_number, hasGeneratedImage: page.generated_image !== null })) }) };
      }
      const result = await api.createEpisodeExport(episodeId, request.current.payload, request.current.key, organizationId);
      if (isCurrent()) setJobId(result.job_id);
    } catch (cause) { if (isCurrent()) setError(userErrorMessage(cause, language)); }
    finally { if (isCurrent()) { busyRef.current = false; setBusy(false); } }
  };
  const label = completed ? refreshMessage(language, 'pdfSave') : terminal ? refreshMessage(language, 'pdfRegenerate') : jobId !== null ? refreshMessage(language, 'pdfPreparing') : refreshMessage(language, 'pdfSaveAs');
  return <View><PrimaryButton compact label={label} onPress={() => { void start(); }} disabled={jobId !== null && !completed && !terminal} loading={busy} variant="secondary" testID="reader-save-pdf" />{error === null ? null : <Text accessibilityRole="alert" style={textStyles.caption}>{error}</Text>}{job.isError ? <PrimaryButton compact label={refreshMessage(language, 'retry')} onPress={() => { void job.refetch(); }} variant="ghost" /> : null}</View>;
}
