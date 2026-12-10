import { createContext, useContext, type PropsWithChildren, type RefObject, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Notice } from '@/components/Notice';
import { SpaceBackground } from '@/components/SpaceBackground';
import { colors, radius, spacing, textStyles } from '@/constants/theme';
import { t } from '@/lib/i18n';
import { useOptionalAppState } from '@/state/appState';
import { useNetworkStatus } from '@/state/networkStatus';

const EmbeddedScreenContext = createContext(false);

// The workflow shell owns all safe-area edges; standalone screens own every edge.
export function EmbeddedScreenProvider({ children }: PropsWithChildren): React.JSX.Element {
  return <EmbeddedScreenContext.Provider value>{children}</EmbeddedScreenContext.Provider>;
}

interface ScreenProps extends PropsWithChildren {
  /**
   * `auto` keeps the pre-auth language choice but never exposes credit UI on
   * ordinary authenticated screens. Manga opts into `language` explicitly.
   */
  chrome?: 'auto' | 'language' | 'none';
  title: string;
  eyebrow?: string;
  subtitle?: string;
  showHeader?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  scrollViewRef?: RefObject<ScrollView | null>;
  testID?: string;
  footer?: ReactNode;
  /** Conversation lists own their scrolling; keep their composer outside it. */
  scroll?: boolean;
  /** A bottom tab bar already owns the device's bottom safe-area inset. */
  bottomSafeArea?: boolean;
}

export function Screen({
  chrome = 'auto',
  title,
  eyebrow,
  subtitle,
  showHeader = true,
  refreshing = false,
  onRefresh,
  scrollViewRef,
  testID,
  footer,
  scroll = true,
  bottomSafeArea = true,
  children
}: ScreenProps): React.JSX.Element {
  const { language, online, setLanguage } = useNetworkStatus();
  const session = useOptionalAppState()?.session ?? null;
  const embedded = useContext(EmbeddedScreenContext);
  const showLanguageSwitcher = chrome === 'language' || (chrome === 'auto' && session === null);
  const showChrome = !embedded && chrome !== 'none' && showLanguageSwitcher;
  const content = <>
    {showHeader ? (
      <View style={styles.header}>
        {eyebrow === undefined ? null : <Text style={styles.eyebrow}>{eyebrow}</Text>}
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        {subtitle === undefined ? null : <Text style={styles.subtitle}>{subtitle}</Text>}
      </View>
    ) : null}
    {online ? null : <Notice message={t(language, 'shared.screen.offline')} tone="warning" />}
    {children}
  </>;
  return (
    <SafeAreaView edges={embedded ? [] : bottomSafeArea ? ['top', 'bottom', 'left', 'right'] : ['top', 'left', 'right']} style={[styles.safeArea, embedded ? styles.embeddedSafeArea : null]} testID={testID}>
      {embedded ? null : <SpaceBackground />}
      <StatusBar backgroundColor={colors.canvas} barStyle="light-content" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.keyboardAvoider}>
        {!showChrome ? null : <View style={styles.chrome}>
          {showLanguageSwitcher ? (
            <View accessibilityLabel="Language / 言語" style={styles.languageSwitcher}>
              <Pressable
                accessibilityLabel="English"
                accessibilityRole="radio"
                accessibilityState={{ checked: language === 'en' }}
                onPress={() => void setLanguage('en')}
                style={{
                  ...styles.languageOption,
                  ...(language === 'en' ? styles.languageOptionActive : {})
                }}
              >
                <Text style={language === 'en' ? styles.languageTextActive : styles.languageText}>English</Text>
              </Pressable>
              <Pressable
                accessibilityLabel="日本語"
                accessibilityRole="radio"
                accessibilityState={{ checked: language === 'ja' }}
                onPress={() => void setLanguage('ja')}
                style={{
                  ...styles.languageOption,
                  ...(language === 'ja' ? styles.languageOptionActive : {})
                }}
              >
                <Text style={language === 'ja' ? styles.languageTextActive : styles.languageText}>日本語</Text>
              </Pressable>
            </View>
          ) : null}
        </View>}
        {scroll ? <ScrollView
          automaticallyAdjustKeyboardInsets
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, embedded ? styles.embeddedContent : null]}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh === undefined ? undefined : (
              <RefreshControl
                colors={[colors.primary]}
                onRefresh={onRefresh}
                progressBackgroundColor={colors.surfaceAlt}
                refreshing={refreshing}
                tintColor={colors.primary}
              />
            )
          }
          ref={scrollViewRef}
        >
          {content}
        </ScrollView> : <View style={styles.fixedContent}>{content}</View>}
        {footer === undefined ? null : <View style={{ padding: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }}>{footer}</View>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fixedContent: { flex: 1, minHeight: 0, padding: spacing.md, gap: spacing.sm },
  chrome: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  content: {
    gap: spacing.sm,
    padding: spacing.md,
    paddingBottom: 112
  },
  embeddedContent: { paddingBottom: spacing.md },
  embeddedSafeArea: { backgroundColor: 'transparent' },
  eyebrow: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0,
    textTransform: 'uppercase'
  },
  header: {
    backgroundColor: 'rgba(11, 8, 20, 0.86)',
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    gap: 3,
    marginHorizontal: -spacing.md,
    marginTop: 0,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  keyboardAvoider: {
    flex: 1
  },
  languageOption: {
    alignItems: 'center',
    borderColor: colors.border,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 44,
    minWidth: 54,
    paddingHorizontal: spacing.sm
  },
  languageOptionActive: {
    backgroundColor: colors.warningSurface,
    borderColor: colors.controlBorder
  },
  languageSwitcher: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.xs
  },
  languageText: {
    ...textStyles.caption,
    color: colors.muted
  },
  languageTextActive: {
    ...textStyles.caption,
    color: colors.primary,
    fontWeight: '700'
  },
  safeArea: {
    backgroundColor: colors.canvas,
    flex: 1
  },
  subtitle: {
    ...textStyles.caption,
    color: colors.muted
  },
  title: {
    ...textStyles.title
  }
});
