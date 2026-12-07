import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '@/components/PrimaryButton';
import { colors, spacing, textStyles } from '@/constants/theme';
import type { AssetQuoteTarget } from '@/domain/assetGenerationQuote';
import type { GenerationQuoteSnapshot } from '@/domain/generationQuoteController';
import type { UiLanguage } from '@/domain/types';
import { assetQuoteMessages, assetQuoteMessage } from '@/lib/assetQuoteMessages';
import { appendAiProviderDisclosure } from '@/lib/aiProviderDisclosure';
import { CreditPurchaseActions } from '@/components/CreditPurchaseActions';
import { useGenerationAffordability } from '@/hooks/useGenerationAffordability';
import { refreshMessage } from '@/lib/i18nRefreshMessages';
export function AssetGenerationQuoteDialog({ state, language, canAccept, onAccept, onClose, onReconcile, onRequote, onSelectRenderStyle }: {
  state: GenerationQuoteSnapshot<AssetQuoteTarget>; language: UiLanguage; canAccept: boolean;
  onAccept: () => void; onClose: () => void; onReconcile: () => void; onRequote: () => void;
  onSelectRenderStyle?: (style: 'color' | 'monochrome') => void;
}): React.JSX.Element {
  const copy = assetQuoteMessages(language); const quote = state.quote;
  const affordability = useGenerationAffordability(quote?.quote_id ?? null, quote?.amount_credits ?? 0, state.visible);
  const insufficient = affordability.status === 'insufficient' || quote?.blockers.some(blocker => /INSUFFICIENT_CREDITS/i.test(blocker)) === true;
  const message = ['quoting', 'accepting', 'unknown', 'stale', 'blocked', 'error', 'unavailable'].includes(state.phase) ? copy[state.phase as 'quoting'] : null;
  return <Modal visible={state.visible} onRequestClose={onClose} animationType="slide" presentationStyle="pageSheet">
    <SafeAreaProvider><SafeAreaView style={styles.root} edges={['top', 'bottom']}><View accessibilityViewIsModal onAccessibilityEscape={onClose} style={styles.root}>
      <View style={styles.header}><Text accessibilityRole="header" style={textStyles.title}>{copy.title}</Text><PrimaryButton label={copy.close} onPress={onClose} variant="ghost" testID="asset-quote-close" /></View>
      <ScrollView contentContainerStyle={styles.body}>
        {state.target === null ? null : <><Text style={textStyles.title}>{state.target.label}</Text><Text style={textStyles.body}>{copy[state.target.request.operation]}</Text></>}
        {message === null ? null : <Text style={textStyles.body}>{message}</Text>}
        {quote === null ? null : <>
          <Text style={textStyles.title}>{assetQuoteMessage(language, 'cost', { amount: quote.amount_credits })}</Text>
        </>}
        <Text style={textStyles.caption}>{appendAiProviderDisclosure(copy.beforeAccept, language, state.target?.request.operation === 'entity_import_analysis' ? 'image' : 'text')}</Text>
        {insufficient ? <CreditPurchaseActions language={language} onLeave={onClose} /> : state.target?.request.operation === 'entity_import_analysis' ? null : <Text style={textStyles.caption}>{refreshMessage(language, 'assetImageMinutes')}</Text>}
        {affordability.failed ? <PrimaryButton label={refreshMessage(language, 'checkAgain')} onPress={affordability.retry} variant="secondary" /> : null}
      </ScrollView>
      <View style={styles.header}>
        {!insufficient && ['review', 'unknown', 'accepting'].includes(state.phase) ? <>
          <PrimaryButton label={state.target?.request.operation === 'entity_import_analysis' ? copy.confirm : quote?.render_style === 'monochrome' ? refreshMessage(language, 'generateMono') : refreshMessage(language, 'assetQuoteColor')} disabled={!canAccept || affordability.status !== 'ready'} loading={state.phase === 'accepting'} onPress={onAccept} testID="asset-quote-accept" />
          {onSelectRenderStyle === undefined || state.target?.request.operation === 'entity_import_analysis' ? null : <PrimaryButton label={quote?.render_style === 'monochrome' ? refreshMessage(language, 'color') : refreshMessage(language, 'generateMono')} disabled={!canAccept || affordability.status !== 'ready' || state.phase !== 'review'} onPress={() => onSelectRenderStyle(quote?.render_style === 'monochrome' ? 'color' : 'monochrome')} variant="secondary" testID="asset-quote-alternate-style" />}
        </> : null}
        {state.phase === 'unknown' ? <PrimaryButton label={copy.reconcile} onPress={onReconcile} variant="secondary" testID="asset-quote-reconcile" /> : null}
        {['stale', 'error', 'blocked'].includes(state.phase) ? <PrimaryButton label={copy.refresh} onPress={onRequote} variant="secondary" testID="asset-quote-refresh" /> : null}
      </View>
    </View></SafeAreaView></SafeAreaProvider>
  </Modal>;
}
const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: colors.canvas }, header: { padding: spacing.md, gap: spacing.sm }, body: { padding: spacing.md, gap: spacing.md } });
