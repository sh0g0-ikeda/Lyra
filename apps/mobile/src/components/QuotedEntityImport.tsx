import { refreshMessage } from '@/lib/i18nRefreshMessages';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AssetGenerationQuoteDialog } from '@/components/AssetGenerationQuoteDialog';
import { EntityReferenceUploadStatus } from '@/components/EntityReferenceUploadStatus';
import { JobStatusCard } from '@/components/JobStatusCard';
import { Notice } from '@/components/Notice';
import { PrimaryButton } from '@/components/PrimaryButton';
import { textStyles } from '@/constants/theme';
import { entityImportResponseSchema } from '@/domain/apiSchemas';
import type { EntityType } from '@/domain/types';
import { useAssetGenerationQuote } from '@/hooks/useAssetGenerationQuote';
import type { LyraMobileApiClient } from '@/lib/api';
import { assetQuoteMessages } from '@/lib/assetQuoteMessages';
import { appendAiProviderDisclosure } from '@/lib/aiProviderDisclosure';
import { confirmAction } from '@/lib/confirm';
import { DirectEntityUploadError, uploadAndImportEntityReference, type BinaryUploadSource, type DirectEntityUploadStage } from '@/lib/directEntityReferenceUpload';
import { EntityReferenceImagePreparationError, prepareEntityReferenceImage } from '@/lib/prepareEntityReferenceImage';
import { jobQueryKey } from '@/lib/queryKeys';
import { useAppState } from '@/state/appState';
export type ImportedEntityDetails = Awaited<ReturnType<LyraMobileApiClient['importEntityImage']>>;
export type ImportedEntityApplyMode = 'apply-details' | 'confirm-only';
export type ImportedEntityApplyOutcome = 'confirmed' | 'confirmation-unknown';
interface Props { entityId: string | null; entityType: EntityType; entityName: string; workId: string | null; draftRevision: string; parentBusy?: boolean; autoStart?: boolean; onAutoStartConsumed?: () => void; onRequireSavedEntity?: () => Promise<void>; onApply: (result: ImportedEntityDetails, expectedRevision: string, mode: ImportedEntityApplyMode) => ImportedEntityApplyOutcome | Promise<ImportedEntityApplyOutcome>; onRefreshConfirmation: () => void | Promise<void>; onBusyChange: (busy: boolean) => void; }
interface Upload { source: BinaryUploadSource; mimeType: import('@/domain/payloads').EntityReferenceUploadMimeType; sizeBytes: number; token: string | null; scope: string; revision: string; dispose: () => void; }
type LocalImageInputErrorCode = 'PICKER_FAILED' | 'MIME_UNSUPPORTED' | 'FILE_UNREADABLE' | 'FILE_TOO_LARGE' | 'CONVERSION_FAILED';
class LocalImageInputError extends Error {
  public constructor(public readonly code: LocalImageInputErrorCode) {
    super(code);
    this.name = 'LocalImageInputError';
  }
}
// Uploading only obtains a server-owned source token. Analysis begins through
// quote acceptance, and its result never writes the editor without confirmation.
export function QuotedEntityImport(props: Props): React.JSX.Element {
  const { api, language, session, sessionKey, selection, hasCapability, trackJob } = useAppState();
  const organizationId = selection.organizationId;
  const scope = JSON.stringify([sessionKey, organizationId, props.workId, props.entityId, props.entityType]);
  const enabled = session?.capabilities?.generation_quotes === true && hasCapability('generate') && props.workId !== null;
  const copy = assetQuoteMessages(language);
  const queryClient = useQueryClient();
  const onApply = props.onApply;
  const [upload, setUpload] = useState<Upload | null>(null);
  const [uploadScope, setUploadScope] = useState(scope);
  if (uploadScope !== scope) {
    setUploadScope(scope);
    setUpload(null);
  }
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<DirectEntityUploadStage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [job, setJob] = useState<{ id: string; scope: string; revision: string } | null>(null);
  const [appliedJobId, setAppliedJobId] = useState<string | null>(null);
  const [applyFailure, setApplyFailure] = useState<'safe-error' | 'confirmation-unknown' | null>(null);
  const [applying, setApplying] = useState(false);
  const abort = useRef<AbortController | null>(null); const cachedDisposer = useRef<(() => void) | null>(null);
  const lock = useRef(false); const entityPreparation = useRef<Promise<void> | null>(null); const alive = useRef(true);
  const autoStartKey = props.autoStart === true ? `${scope}:${props.draftRevision}` : null;
  const onAutoStartConsumed = props.onAutoStartConsumed;
  const consumedAutoStartKey = useRef<string | null>(null);
  const startUploadRef = useRef<(retry: boolean) => Promise<void>>(async () => undefined);
  const autoApplyAttemptedJob = useRef<string | null>(null);
  const current = useRef({ scope, revision: props.draftRevision, enabled });
  useLayoutEffect(() => { current.current = { scope, revision: props.draftRevision, enabled }; }, [scope, props.draftRevision, enabled]);
  const disposeCached = (): void => { cachedDisposer.current?.(); cachedDisposer.current = null; };
  useEffect(() => { alive.current = true; return () => { alive.current = false; abort.current?.abort(); disposeCached(); }; }, []);
  useEffect(() => { abort.current?.abort(); disposeCached(); }, [scope]);
  const quote = useAssetGenerationQuote({
    api, contextKey: scope, organizationId, enabled,
    onAccepted: async (receipt, target, originKey) => {
      if (receipt.job_id === null || !alive.current || current.current.scope !== originKey) return;
      disposeCached(); setJob({ id: receipt.job_id, scope: originKey, revision: target.revision }); setUpload(null); setAppliedJobId(null); setApplyFailure(null);
      await trackJob(receipt.job_id).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: ['session', sessionKey] });
    }
  });
  const jobId = job?.scope === scope ? job.id : null;
  const jobQuery = useQuery({ queryKey: jobQueryKey(sessionKey, jobId, organizationId), enabled: jobId !== null, queryFn: () => api.getJob(jobId ?? '', organizationId), refetchInterval: (query) => query.state.data?.status === 'queued' || query.state.data?.status === 'processing' ? 2500 : false });
  const importJob = jobQuery.data?.id === jobId && jobQuery.data?.job_type === 'entity_import_analysis' && (jobQuery.data.params.entity_id ?? null) === props.entityId && jobQuery.data.params.entity_type === props.entityType ? jobQuery.data : null;
  const parsedResult = entityImportResponseSchema.safeParse(importJob?.status === 'completed' ? importJob.result : null);
  const result = parsedResult.success ? parsedResult.data : null;
  const activeJob = jobId !== null && (jobQuery.data === undefined || importJob?.status === 'queued' || importJob?.status === 'processing');
  const acceptancePending = quote.state.phase === 'unknown' || quote.state.phase === 'accepting';
  const busy = uploading || activeJob || acceptancePending;
  const localImageError = error instanceof LocalImageInputError ? error : null;
  const localImageMessage = localImageError?.code === 'PICKER_FAILED' ? copy.imagePickerError
    : localImageError?.code === 'MIME_UNSUPPORTED' ? copy.imageType
    : localImageError?.code === 'FILE_TOO_LARGE' ? copy.imageTooLarge
    : localImageError?.code === 'CONVERSION_FAILED' ? copy.imageConversionError : localImageError?.code === 'FILE_UNREADABLE' ? copy.imageFileError : null;
  const onBusyChange = props.onBusyChange;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  const openQuote = async (item: Upload): Promise<void> => {
    if (item.token === null || item.scope !== current.current.scope || item.revision !== current.current.revision || !current.current.enabled || !alive.current) return;
    await quote.controller.open({ label: props.entityName.trim() || copy.entity_import_analysis, revision: item.revision,
      request: { operation: 'entity_import_analysis', upload_token: item.token, entity_type: props.entityType, ...(props.entityId === null ? {} : { entity_id: props.entityId }) } });
  };
  const startUpload = async (retry: boolean): Promise<void> => {
    if (lock.current || !enabled || props.parentBusy || activeJob || acceptancePending) return;
    lock.current = true; setUploading(true); setError(null);
    const controller = new AbortController(); abort.current?.abort(); abort.current = controller;
    const origin = scope; const originRevision = current.current.revision;
    try {
      let item = retry && upload?.scope === origin ? upload : null;
      if (item === null) {
        let chosen: ImagePicker.ImagePickerResult;
        try {
          chosen = await ImagePicker.launchImageLibraryAsync({ allowsEditing: false, base64: false, mediaTypes: ['images'], quality: 1 });
        } catch {
          throw new LocalImageInputError('PICKER_FAILED');
        }
        if (chosen.canceled || !alive.current || current.current.scope !== origin) return;
        const asset = chosen.assets[0];
        if (asset === undefined) throw new LocalImageInputError('FILE_UNREADABLE');
        let prepared: Awaited<ReturnType<typeof prepareEntityReferenceImage>>;
        try {
          prepared = await prepareEntityReferenceImage(asset.uri);
        } catch (error) { if (error instanceof EntityReferenceImagePreparationError) throw new LocalImageInputError(error.code); throw new LocalImageInputError('FILE_UNREADABLE'); }
        if (!alive.current || current.current.scope !== origin || current.current.revision !== originRevision || !current.current.enabled || controller.signal.aborted) { prepared.dispose(); return; }
        disposeCached();
        cachedDisposer.current = prepared.dispose;
        item = { source: prepared.file.source, mimeType: prepared.mimeType, sizeBytes: prepared.sizeBytes, token: null, scope: origin, revision: originRevision, dispose: prepared.dispose };
        setUpload(item);
      }
      const pending = item; setProgress(0);
      const token = await uploadAndImportEntityReference({
        source: pending.source, mimeType: pending.mimeType, sizeBytes: pending.sizeBytes, entityType: props.entityType, entityId: props.entityId,
        resumeFinalizeToken: pending.token, signal: controller.signal,
        createPresignedUpload: (body) => api.createEntityReferenceUpload(body, organizationId),
        finalizeImport: async (uploadToken) => uploadToken,
        onFinalizeTokenReady: (uploadToken) => { if (alive.current && current.current.scope === origin) { disposeCached(); setUpload({ ...pending, token: uploadToken }); } },
        onProgress: (value) => { if (alive.current && current.current.scope === origin) setProgress(value); },
        onStageChange: (value) => { if (alive.current && current.current.scope === origin) setStage(value === 'finalize' ? null : value); }
      });
      if (!alive.current || current.current.scope !== origin || current.current.revision !== originRevision || !current.current.enabled || controller.signal.aborted) return;
      const completed = { ...pending, token }; setUpload(completed); setStage(null);
      await openQuote(completed);
    } catch (cause) { if (alive.current && current.current.scope === origin) setError(cause); }
    finally { lock.current = false; if (abort.current === controller) abort.current = null; if (alive.current) setUploading(false); }
  };
  useLayoutEffect(() => { startUploadRef.current = startUpload; });
  useEffect(() => {
    if (autoStartKey === null || consumedAutoStartKey.current === autoStartKey) return;
    consumedAutoStartKey.current = autoStartKey;
    onAutoStartConsumed?.();
    void startUploadRef.current(false);
  }, [autoStartKey, onAutoStartConsumed]);
  const beginUpload = async (): Promise<void> => {
    if (props.entityId !== null) {
      await startUpload(false);
      return;
    }
    if (props.onRequireSavedEntity === undefined || entityPreparation.current !== null) return;
    const preparation = props.onRequireSavedEntity();
    entityPreparation.current = preparation;
    try {
      await preparation;
    } catch (cause) {
      if (alive.current) setError(cause);
    } finally {
      if (entityPreparation.current === preparation) entityPreparation.current = null;
    }
  };
  const requestUpload = (): void => confirmAction({ language, title: copy.reviewImport, message: appendAiProviderDisclosure(copy.imageType, language, 'image'), confirmLabel: copy.reviewImport, onConfirm: () => { void beginUpload(); } });
  const applyLock = useRef(false);
  const apply = useCallback(async (mode: ImportedEntityApplyMode): Promise<void> => {
    if (result === null || jobId === null || job?.scope !== scope) return;
    const revision = current.current.revision; const id = jobId;
    if ((mode === 'apply-details' && job.revision !== revision) || applyLock.current) return;
    applyLock.current = true; setApplying(true); setApplyFailure(null);
    try {
      const outcome = await onApply(result, revision, mode);
      if (!alive.current || current.current.scope !== scope) return;
      if (outcome === 'confirmed') setAppliedJobId(id);
      else setApplyFailure('confirmation-unknown');
    } catch {
      if (alive.current && current.current.scope === scope) setApplyFailure('safe-error');
    } finally {
      applyLock.current = false; if (alive.current) setApplying(false);
    }
  }, [job, jobId, onApply, result, scope]);
  useEffect(() => {
    if (result === null || jobId === null || appliedJobId === jobId || autoApplyAttemptedJob.current === jobId || job?.scope !== scope || job.revision !== current.current.revision) return;
    autoApplyAttemptedJob.current = jobId;
    void apply('apply-details');
  }, [appliedJobId, apply, job, jobId, result, scope]);
  const refreshConfirmation = async (): Promise<void> => {
    if (applying) return;
    setApplying(true);
    try { await props.onRefreshConfirmation(); }
    finally { if (alive.current) setApplying(false); }
  };
  const revisionChanged = job?.scope === scope && job.revision !== props.draftRevision;
  return <View>
    <PrimaryButton label={refreshMessage(language, 'uploadCharacter')} disabled={!enabled || props.parentBusy || busy || quote.state.phase === 'quoting'} loading={uploading} onPress={requestUpload} variant="secondary" testID="quoted-import-upload" />
    <EntityReferenceUploadStatus language={language} isPending={uploading} error={error instanceof DirectEntityUploadError ? error : null} onCancel={() => abort.current?.abort()} onRetry={() => { void startUpload(true); }} progress={progress} stage={stage} />
    {upload?.scope === scope && upload.token !== null && !uploading && !activeJob ? <PrimaryButton label={copy.title} onPress={() => { void openQuote(upload); }} variant="secondary" testID="quoted-import-review" /> : null}
    {acceptancePending ? <Notice message={copy.unknown} actionLabel={copy.reconcile} onAction={() => { void quote.controller.reconcile(); }} tone="warning" /> : null}
    {localImageMessage !== null ? <Notice message={localImageMessage} tone="warning" /> : error !== null && !(error instanceof DirectEntityUploadError) || jobQuery.error !== null || (importJob?.status === 'completed' && !parsedResult.success) ? <Notice message={copy.importError} tone="warning" /> : null}
    {activeJob ? <Text style={textStyles.caption}>{copy.importPending}</Text> : null}
    <JobStatusCard api={api} sessionKey={sessionKey} organizationId={organizationId} language={language} jobId={jobId} job={importJob ?? undefined} onCompleted={() => { void jobQuery.refetch(); }} />
    {result === null || appliedJobId === jobId ? null
      : applyFailure === 'confirmation-unknown' ? <><Notice message={copy.importConfirmationUnknown} tone="warning" /><PrimaryButton label={copy.importRefreshConfirmation} loading={applying} onPress={() => { void refreshConfirmation(); }} testID="quoted-import-refresh-confirmation" variant="secondary" /></>
      : applyFailure === 'safe-error' ? <><Notice message={copy.importError} tone="warning" /><PrimaryButton label={copy.importConfirmRetry} loading={applying} onPress={() => { void apply(revisionChanged ? 'confirm-only' : 'apply-details'); }} testID="quoted-import-retry-confirm" variant="secondary" /></>
      : revisionChanged ? <><Notice message={copy.importChangedConfirm} tone="info" /><PrimaryButton label={copy.importConfirmOnly} loading={applying} onPress={() => { void apply('confirm-only'); }} testID="quoted-import-confirm-stale" variant="secondary" /></>
      : <Notice message={copy.importReady} tone="info" />}
    <AssetGenerationQuoteDialog state={quote.state} language={language} canAccept={quote.controller.canAccept()} onAccept={() => { void quote.controller.accept(); }} onClose={() => quote.controller.close()} onReconcile={() => { void quote.controller.reconcile(); }} onRequote={() => { if (upload !== null) void openQuote(upload); }} />
  </View>;
}
