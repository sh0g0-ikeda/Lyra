import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { PrimaryButton } from '@/components/PrimaryButton';
import { colors, radius, spacing, textStyles } from '@/constants/theme';
import type { PageQuoteSnapshot } from '@/domain/pageGenerationQuoteController';
import type { UiLanguage } from '@/domain/types';
import { CreditPurchaseActions } from '@/components/CreditPurchaseActions';
import { useGenerationAffordability } from '@/hooks/useGenerationAffordability';
import { pageWorkflowMessage as message } from '@/lib/pageWorkflowMessages';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

export function PageGenerationQuoteDialog({ state, language, canAccept, onAccept, onClose, onReconcile, onRequote, onSelectRenderStyle }: {
  state: PageQuoteSnapshot; language: UiLanguage; canAccept: boolean;
  onSelectRenderStyle?: (style: 'color' | 'monochrome') => void;
  onAccept: () => void; onClose: () => void; onReconcile: () => void; onRequote: () => void;
}): React.JSX.Element {
  const busy = state.phase === 'quoting' || state.phase === 'accepting';
  const quote = state.quote;
  const affordability = useGenerationAffordability(quote?.quote_id ?? null, quote?.amount_credits ?? 0, state.visible);
  const insufficient = affordability.status === 'insufficient' || quote?.blockers.some(blocker => /INSUFFICIENT_CREDITS/i.test(blocker)) === true;
  const phaseMessage = state.phase === 'quoting' ? 'quoteLoading' : state.phase === 'accepting' ? 'quoteAccepting' : state.phase === 'unknown' ? 'quoteUnknown' : state.phase === 'stale' ? 'quoteStale' : state.phase === 'blocked' ? 'quoteBlocked' : state.phase === 'unavailable' ? 'quoteUnavailable' : state.phase === 'error' ? 'quoteError' : null;
  return <Modal visible={state.visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
    <SafeAreaProvider><SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={styles.root}>
        <View style={styles.header}><Text accessibilityRole="header" style={styles.title}>{message(language, 'quoteTitle')}</Text><PrimaryButton label={message(language, 'quoteCancel')} onPress={onClose} variant="ghost" testID="page-quote-close" /></View>
        <ScrollView contentContainerStyle={styles.body}>
          {state.target === null ? null : <Text style={styles.title}>{message(language, 'page', { number: state.target.pageNumber })}</Text>}
          {phaseMessage === null ? null : <Text style={styles.copy}>{message(language, phaseMessage)}</Text>}
          {quote === null ? null : <>
            <Text style={styles.copy}>{refreshMessage(language, 'imagesOne')}</Text>
            <Text style={styles.price}>{message(language, 'quoteCost', { amount: quote.amount_credits })}</Text>
          </>}
          {insufficient ? <CreditPurchaseActions language={language} onLeave={onClose} /> : <Text style={styles.help}>{refreshMessage(language, 'imagesMinutes')}</Text>}
          {affordability.failed ? <PrimaryButton label={refreshMessage(language, 'checkAgain')} onPress={affordability.retry} variant="secondary" /> : null}
        </ScrollView>
        <View style={styles.footer}>
          {!insufficient && ['review', 'unknown', 'accepting'].includes(state.phase) ? <>
            <PrimaryButton label={refreshMessage(language, 'color')} disabled={!canAccept || busy || affordability.status !== 'ready'} loading={state.phase === 'accepting'} onPress={() => state.target?.renderStyle === 'monochrome' && onSelectRenderStyle ? onSelectRenderStyle('color') : onAccept()} testID="page-quote-accept" />
            {onSelectRenderStyle === undefined ? null : <PrimaryButton label={refreshMessage(language, 'generateMono')} disabled={!canAccept || busy || affordability.status !== 'ready'} onPress={() => state.target?.renderStyle === 'monochrome' ? onAccept() : onSelectRenderStyle('monochrome')} variant="secondary" testID="page-quote-monochrome" />}
          </> : null}
          {state.phase === 'unknown' ? <PrimaryButton label={message(language, 'quoteRetry')} onPress={onReconcile} variant="secondary" testID="page-quote-reconcile" /> : null}
          {state.phase === 'stale' || state.phase === 'error' || state.phase === 'blocked' ? <PrimaryButton label={message(language, 'quoteRequote')} onPress={onRequote} variant="secondary" testID="page-quote-refresh" /> : null}
        </View>
      </View>
    </SafeAreaView></SafeAreaProvider>
  </Modal>;
}
const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: colors.canvas }, header: { padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, gap: spacing.sm }, title: { ...textStyles.title }, body: { padding: spacing.md, gap: spacing.md }, copy: { ...textStyles.body }, help: { ...textStyles.caption }, footer: { padding: spacing.md, gap: spacing.sm }, price: { ...textStyles.title, color: colors.primary, borderRadius: radius.sm, paddingVertical: spacing.sm } });
