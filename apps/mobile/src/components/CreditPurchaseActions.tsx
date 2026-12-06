import { Text, View } from 'react-native';
import { PrimaryButton } from '@/components/PrimaryButton';
import { spacing, textStyles } from '@/constants/theme';
import type { UiLanguage } from '@/domain/types';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

export function CreditPurchaseActions({ language, onLeave }: { language: UiLanguage; onLeave?: () => void }): React.JSX.Element {
  const open = async (billingSection: 'credits' | 'plans'): Promise<void> => {
    onLeave?.();
    const { navigationRef } = await import('@/navigation/navigationRef');
    if (navigationRef.isReady()) navigationRef.navigate('Account', { billingSection });
  };
  return <View style={{ gap: spacing.sm }} testID="insufficient-credit-actions">
    <Text style={textStyles.body}>{refreshMessage(language, 'insufficientCredits')}</Text>
    <PrimaryButton label={refreshMessage(language, 'purchaseCredits')} onPress={() => { void open('credits'); }} />
    <PrimaryButton label={refreshMessage(language, 'planChange')} onPress={() => { void open('plans'); }} variant="secondary" />
  </View>;
}
