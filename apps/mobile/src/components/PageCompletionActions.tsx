import type { ReactNode, RefObject } from 'react';
import { StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/PrimaryButton';
import { spacing } from '@/constants/theme';
import type { UiLanguage } from '@/domain/types';
import { t } from '@/lib/i18n';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

interface PageCompletionActionsProps {
  exportSection: ReactNode;
  generationSection: ReactNode;
}

export function PageCompletionActions({
  exportSection,
  generationSection
}: PageCompletionActionsProps): React.JSX.Element {
  return (
    <>
      {generationSection}
      {exportSection}
    </>
  );
}

interface PageGenerationStartActionsProps { buttonRef?: RefObject<View | null>; canGenerate: boolean; disabledReason?: string; generateLoading?: boolean; language: UiLanguage; onGenerate: () => void; }

// Keep page-generation wording local to this flow; generic generation labels are shared by character workflows.
export function PageGenerationStartActions({ buttonRef, canGenerate, disabledReason, generateLoading = false, language, onGenerate }: PageGenerationStartActionsProps): React.JSX.Element {
  return <View style={styles.actions}>
    <PrimaryButton buttonRef={buttonRef} disabled={!canGenerate} disabledReason={disabledReason} label={refreshMessage(language, 'defaultPageGenerate')} loading={generateLoading} onPress={onGenerate} testID="page-generation-action" />
  </View>;
}

interface PageConfirmationActionProps { buttonRef?: RefObject<View | null>; canConfirm: boolean; confirmed: boolean; disabledReason?: string; confirmLoading?: boolean; language: UiLanguage; onConfirm: () => void; onReopen: () => void; reopenLoading?: boolean; }

export function PageConfirmationAction({ buttonRef, canConfirm, confirmed, disabledReason, confirmLoading = false, language, onConfirm, onReopen, reopenLoading = false }: PageConfirmationActionProps): React.JSX.Element {
  return confirmed
    ? <PrimaryButton buttonRef={buttonRef} disabled={!canConfirm} disabledReason={disabledReason} label={t(language, 'reopenPage')} loading={reopenLoading} onPress={onReopen} testID="page-reopen-action" variant="secondary" />
    : <PrimaryButton buttonRef={buttonRef} disabled={!canConfirm} disabledReason={disabledReason} label={t(language, 'confirmPage')} loading={confirmLoading} onPress={onConfirm} testID="page-confirm-action" variant="secondary" />;
}

const styles = StyleSheet.create({ actions: { alignItems: 'stretch', gap: spacing.sm } });
