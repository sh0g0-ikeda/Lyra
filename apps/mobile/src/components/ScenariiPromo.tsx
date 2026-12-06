import { Image, Linking, Pressable, Text, View } from 'react-native';
import { colors, spacing, textStyles } from '@/constants/theme';
import type { UiLanguage } from '@/domain/types';
import { refreshMessage } from '@/lib/i18nRefreshMessages';

export function ScenariiPromo({ language, onError }: { language: UiLanguage; onError: (message: string) => void }): React.JSX.Element {
  return <Pressable accessibilityRole="link" onPress={() => { void Linking.openURL('https://apps.apple.com/jp/app/%E3%82%B7%E3%83%8A%E3%83%AA%E3%82%A3/id6827467245').catch(() => onError(refreshMessage(language, 'openStoreFailed'))); }} style={{ backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: spacing.md, flexDirection: 'row', gap: spacing.md, alignItems: 'center', minHeight: 84 }} testID="scenarii-link">
    <Image source={require('../../assets/scenarii-icon.png')} style={{ width: 56, height: 56, borderRadius: 13 }} />
    <View style={{ flex: 1, gap: spacing.xs }}><Text style={textStyles.body}>{refreshMessage(language, 'readerPromoTitle')}</Text><Text style={textStyles.caption}>{refreshMessage(language, 'readerPromoBody')}</Text></View>
  </Pressable>;
}
