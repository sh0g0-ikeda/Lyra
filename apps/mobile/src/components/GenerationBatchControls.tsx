import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { GenerationBatch, GenerationBatchKind, GenerationBatchRenderStyle } from '@/domain/generationBatchContract';
import { acceptGenerationBatchWithReconciliation } from '@/domain/generationBatchContract';
import type { LyraMobileApiClient } from '@/lib/api';
import { PrimaryButton } from '@/components/PrimaryButton';
import { Notice } from '@/components/Notice';
import { CreditPurchaseActions } from '@/components/CreditPurchaseActions';
import { generationAffordability } from '@/domain/generationAffordability';
import { colors, spacing } from '@/constants/theme';
import type { UiLanguage } from '@/domain/types';
import { t } from '@/lib/i18n';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

interface GenerationBatchControlsProps {
  api: LyraMobileApiClient;
  beforeQuote: () => Promise<boolean>;
  canGenerate: boolean;
  episodeId?: string | null;
  kind: GenerationBatchKind;
  language: UiLanguage;
  onCompleted: () => Promise<void> | void;
  organizationId?: string | null;
  renderStyles: readonly GenerationBatchRenderStyle[];
  sessionKey: string;
  workId: string | null;
  triggerRequest?: number;
  autoStart?: boolean;
  continuationPrompt?: string;
  hideAction?: boolean;
}

const activeStatuses = new Set<GenerationBatch['status']>(['running', 'paused', 'needs_review']);
const requestKeyStorageKey = (batchId: string): string => `lyra.mobile.generation-batch.${batchId}.request-key`;

function newestRelevantBatch(batches: readonly GenerationBatch[], kind: GenerationBatchKind): GenerationBatch | null {
  return [...batches]
    .filter((batch) => batch.kind === kind && (activeStatuses.has(batch.status) || batch.status === 'completed'))
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? null;
}

export function GenerationBatchControls(props: GenerationBatchControlsProps): React.JSX.Element | null {
  const queryClient = useQueryClient();
  const [quoted, setQuoted] = useState<{ batch: GenerationBatch; requestKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const acceptInFlight = useRef(false);
  const alive = useRef(true);
  const allowed = useRef(props.canGenerate);
  const [error, setError] = useState<string | null>(null);
  const [insufficient, setInsufficient] = useState(false);
  const handledTrigger = useRef<string | null>(null);
  const scope = `${props.sessionKey}:${props.organizationId ?? 'personal'}:${props.workId ?? 'none'}:${props.episodeId ?? 'none'}:${props.kind}`;
  const scopeRef = useRef(scope);
  const completedRef = useRef(new Set<string>());
  useLayoutEffect(() => {
    scopeRef.current = scope;
    allowed.current = props.canGenerate;
  }, [scope, props.canGenerate]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const capabilityQuery = useQuery({
    queryKey: ['generation-batch-capability', props.sessionKey, props.organizationId],
    queryFn: () => props.api.getGenerationBatchCapabilities(props.organizationId),
    enabled: props.workId !== null,
    staleTime: 60_000,
  });
  const batchesQuery = useQuery({
    queryKey: ['generation-batches', scope],
    queryFn: () => props.api.listGenerationBatches(props.workId ?? '', props.episodeId, props.organizationId),
    enabled: capabilityQuery.data?.enabled === true && props.workId !== null,
    refetchInterval: (query) => {
      const batches = query.state.data ?? [];
      return batches.some((batch) => batch.status === 'running') ? 2_000 : false;
    },
  });
  const batch = useMemo(() => newestRelevantBatch(batchesQuery.data ?? [], props.kind), [batchesQuery.data, props.kind]);

  useEffect(() => {
    scopeRef.current = scope;
    // A workspace switch invalidates a quote and its visible error atomically.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQuoted(null);
    setError(null);
    setInsufficient(false);
  }, [scope]);

  useEffect(() => {
    if (batch?.status !== 'completed' || completedRef.current.has(batch.batch_id)) return;
    completedRef.current.add(batch.batch_id);
    void SecureStore.deleteItemAsync(requestKeyStorageKey(batch.batch_id));
    void props.onCompleted();
  }, [batch, props]);

  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['generation-batches', scope] });
  };
  const acceptQuote = async (target: { batch: GenerationBatch; requestKey: string }, originScope: string): Promise<void> => {
    if (!alive.current || !allowed.current || scopeRef.current !== originScope || acceptInFlight.current) return;
    acceptInFlight.current = true;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setInsufficient(false);
    try {
      const accepted = await acceptGenerationBatchWithReconciliation({
        accept: (batchId, request) => props.api.acceptGenerationBatch(batchId, request, props.organizationId),
        get: (batchId) => props.api.getGenerationBatch(batchId, props.organizationId),
      }, target.batch, target.requestKey);
      if (scopeRef.current !== originScope) return;
      setQuoted(null);
      queryClient.setQueryData<GenerationBatch[]>(['generation-batches', scope], (current = []) => [
        accepted,
        ...current.filter((candidate) => candidate.batch_id !== accepted.batch_id),
      ]);
      await invalidate();
    } catch (cause) {
      if (scopeRef.current === originScope) {
        setError(cause instanceof Error ? cause.message : t(props.language, 'shared.generationBatch.acceptUnknown'));
      }
    } finally {
      acceptInFlight.current = false;
      busyRef.current = false;
      if (scopeRef.current === originScope) setBusy(false);
    }
  };
  const quote = async (renderStyle: GenerationBatchRenderStyle): Promise<void> => {
    if (busyRef.current || quoted !== null || props.workId === null || !props.canGenerate) return;
    const originScope = scope;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!await props.beforeQuote() || scopeRef.current !== originScope) return;
      const result = await props.api.createGenerationBatchQuote({
        work_id: props.workId,
        kind: props.kind,
        ...(props.kind === 'pages' && props.episodeId !== null && props.episodeId !== undefined ? { episode_id: props.episodeId } : {}),
        selection: 'missing_only',
        render_style: renderStyle,
      }, props.organizationId);
      if (scopeRef.current !== originScope) return;
      const balance = props.organizationId == null
        ? await props.api.getBalance()
        : await props.api.getOrganizationCreditBalance(props.organizationId);
      if (scopeRef.current !== originScope) return;
      if (generationAffordability(result.maximum_credits, balance) !== 'ready' || result.blockers.some(blocker => blocker.code === 'INSUFFICIENT_CREDITS')) {
        setInsufficient(true);
        return;
      }
      if (result.items.length === 0) {
        setError(refreshMessage(props.language, 'missingImages'));
        return;
      }
      const target = { batch: result, requestKey: Crypto.randomUUID() };
      await SecureStore.setItemAsync(requestKeyStorageKey(result.batch_id), target.requestKey);
      setQuoted(target);
      if (props.autoStart === true && props.continuationPrompt === undefined) {
        await acceptQuote(target, originScope);
        return;
      }
      const labels = result.items.map((item) => item.label).join('、');
      const autoConfirm = props.kind === 'character_references'
        ? t(props.language, 'shared.generationBatch.characterAutoConfirm')
        : t(props.language, 'shared.generationBatch.pagesMissingOnly');
      let acceptRequested = false;
      Alert.alert(
        props.continuationPrompt ?? t(props.language, 'shared.generationBatch.confirmTitle'),
        `${labels}\n${t(props.language, 'shared.generationBatch.confirmSummary', { count: result.items.length, credits: result.maximum_credits })}\n${props.kind === 'pages' ? '' : `${autoConfirm}\n`}${refreshMessage(props.language, 'imagesMinutes')}`,
        [
          { text: props.continuationPrompt ? refreshMessage(props.language, 'no') : t(props.language, 'shared.generationBatch.cancel'), style: 'cancel', onPress: () => {
            setQuoted(null);
            void SecureStore.deleteItemAsync(requestKeyStorageKey(result.batch_id));
          } },
          { text: props.continuationPrompt ? refreshMessage(props.language, 'yes') : renderStyle === 'monochrome' ? refreshMessage(props.language, 'generateMono') : refreshMessage(props.language, 'assetQuoteColor'), onPress: () => { acceptRequested = true; void acceptQuote(target, originScope); } },
        ],
        { cancelable: true, onDismiss: () => { if (!acceptRequested) { setQuoted(null); void SecureStore.deleteItemAsync(requestKeyStorageKey(result.batch_id)); } } },
      );
    } catch (cause) {
      if (scopeRef.current === originScope) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      busyRef.current = false;
      if (scopeRef.current === originScope) setBusy(false);
    }
  };

  useEffect(() => {
    if (!props.triggerRequest || capabilityQuery.data?.enabled !== true || props.workId === null) return;
    const trigger = `${scope}:${props.triggerRequest}`;
    if (handledTrigger.current === trigger || busyRef.current) return;
    handledTrigger.current = trigger;
    void quote(props.renderStyles[0] ?? 'color');
    // The trigger is consumed once; changing props during an attempt must not reissue it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.triggerRequest, scope, capabilityQuery.data?.enabled]);
  const cancel = async (): Promise<void> => {
    if (batch === null || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await props.api.cancelGenerationBatch(batch.batch_id, props.organizationId);
      await SecureStore.deleteItemAsync(requestKeyStorageKey(batch.batch_id));
      await invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { busyRef.current = false; setBusy(false); }
  };
  const resume = async (): Promise<void> => {
    if (batch === null || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const requestKey = await SecureStore.getItemAsync(requestKeyStorageKey(batch.batch_id));
      if (requestKey === null) {
        throw new Error(t(props.language, 'shared.generationBatch.resumeKeyMissing'));
      }
      await props.api.resumeGenerationBatch(batch.batch_id, { request_key: requestKey }, props.organizationId);
      await invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { busyRef.current = false; setBusy(false); }
  };

  if (capabilityQuery.data?.enabled !== true || props.workId === null) return null;
  return (
    <View style={styles.container} testID={`generation-batch-${props.kind}`}>
      {props.hideAction ? null : <View style={styles.buttons}>
        {(props.kind === 'pages' ? [props.renderStyles[0] ?? 'color'] : props.renderStyles).map((style) => (
          <PrimaryButton
            key={style}
            disabled={!props.canGenerate || batch?.status === 'running' || quoted !== null}
            label={props.kind === 'character_references'
              ? t(props.language, 'shared.generationBatch.charactersAction')
              : refreshMessage(props.language, 'batchGenerate')}
            loading={busy}
            onPress={() => {
              if (props.kind !== 'pages' || props.renderStyles.length < 2) { void quote(style); return; }
              Alert.alert(refreshMessage(props.language, 'batchGenerate'), undefined, [
                { text: refreshMessage(props.language, 'generateColor'), onPress: () => { void quote('color'); } },
                { text: refreshMessage(props.language, 'generateMono'), onPress: () => { void quote('monochrome'); } },
                { text: t(props.language, 'shared.generationBatch.cancel'), style: 'cancel' },
              ]);
            }}
            variant="secondary"
          />
        ))}
      </View>}
      {insufficient || batch?.blockers.some(blocker => blocker.code === 'INSUFFICIENT_CREDITS') ? <CreditPurchaseActions language={props.language} /> : null}
      {batch !== null ? (
        <View style={styles.status}>
          <Text style={styles.statusText}>{t(props.language, 'shared.generationBatch.status')}: {batch.status} · {batch.progress.completed + batch.progress.skipped}/{batch.progress.total}</Text>
          {batch.items.filter((item) => item.status === 'failed' || item.status === 'needs_review').map((item) => (
            <Text key={item.item_id} style={styles.failure}>• {item.label}: {item.status}</Text>
          ))}
          {batch.status === 'paused' ? <PrimaryButton compact label={t(props.language, 'shared.generationBatch.resume')} onPress={() => { void resume(); }} /> : null}
          {batch.status === 'running' ? <PrimaryButton compact label={t(props.language, 'shared.generationBatch.stop')} onPress={() => { void cancel(); }} variant="danger" /> : null}
        </View>
      ) : null}
      {error === null ? null : <Notice
        actionLabel={quoted === null ? undefined : t(props.language, 'shared.generationBatch.checkAgain')}
        message={error}
        onAction={quoted === null ? undefined : () => { void acceptQuote(quoted, scope); }}
        tone="danger"
      />}
    </View>
  );
}

const styles = StyleSheet.create({
  buttons: { gap: spacing.sm },
  container: { gap: spacing.sm },
  failure: { color: colors.danger, fontSize: 12 },
  status: { gap: spacing.xs },
  statusText: { color: colors.muted, fontSize: 13 },
});
