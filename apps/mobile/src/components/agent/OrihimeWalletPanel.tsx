import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/PrimaryButton';
import { colors, radius, spacing } from '@/constants/theme';
import type { OrihimeBalance } from '@/lib/orihimeApi';

interface OrihimeBalanceButtonProps {
  balance: OrihimeBalance | null | undefined;
  onPress: () => void;
}

export function OrihimeBalanceButton({ onPress }: OrihimeBalanceButtonProps): React.JSX.Element {
  return (
    <Pressable accessibilityLabel="OrihimeAIの設定を開く" accessibilityRole="button" onPress={onPress} style={styles.balanceButton}>
      <Text style={styles.gear}>⚙</Text>
    </Pressable>
  );
}

interface OrihimeSettingsModalProps {
  balance: OrihimeBalance | null | undefined;
  busy: boolean;
  onCharge: (credits: number) => void;
  onClose: () => void;
  onUpdateAutoCharge: (enabled: boolean) => void;
  onResetChat: () => void;
  organizationScoped: boolean;
  resetBusy: boolean;
  visible: boolean;
}

export function OrihimeSettingsModal({ balance, busy, onCharge, onClose, onResetChat, onUpdateAutoCharge, organizationScoped, resetBusy, visible }: OrihimeSettingsModalProps): React.JSX.Element {
  const { bottom } = useSafeAreaInsets();
  const [resetConfirming, setResetConfirming] = useState(false);
  const fullChargeCredits = balance === null || balance === undefined ? 1 : creditsNeededForFullCharge(balance);
  const totalPercent = balance === null || balance === undefined ? 0 : balance.balance_percent + balance.carry_percent;
  const canCharge = balance !== null && balance !== undefined && balance.can_charge && balance.available_lyra_credits > 0;
  const canFullCharge = canCharge && totalPercent < 100 && balance.available_lyra_credits >= fullChargeCredits;
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <View style={styles.backdrop}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled" style={styles.scroll}>
        <View accessibilityLabel="OrihimeAIの設定" style={[styles.sheet, { paddingBottom: Math.max(spacing.xl, bottom + spacing.md) }]}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>OrihimeAIの設定</Text>
            <Pressable accessibilityLabel="OrihimeAIの設定を閉じる" accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
              <Text style={styles.closeText}>×</Text>
            </Pressable>
          </View>
          {balance === undefined ? <Text style={styles.muted}>残高を読み込んでいます…</Text> : null}
          {balance === null ? <Text style={styles.muted}>このサーバーではOrihimeAIの残高設定を利用できません。</Text> : null}
          {balance !== undefined && balance !== null ? (
            <>
              <View style={styles.balanceCard}>
                <Text style={styles.balanceLarge}>残高 {formatPercent(balance.balance_percent)}%</Text>
                <Text style={styles.muted}>利用可能なLyraクレジット {balance.available_lyra_credits}</Text>
                {balance.carry_percent > 0 ? <Text style={styles.carry}>繰越 {formatPercent(balance.carry_percent)}%</Text> : null}
              </View>
              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.label}>自動充電</Text>
                  <Text style={styles.muted}>次の処理に残高が足りない時、既存クレジットから100%まで補います。</Text>
                </View>
                <Switch accessibilityLabel="自動充電" disabled={busy || !balance.can_manage_settings} onValueChange={onUpdateAutoCharge} value={balance.auto_charge_enabled} />
              </View>
              {!balance.can_manage_settings ? <Text style={styles.warning}>この請求元の設定を変更する権限がありません。</Text> : null}
              <View style={styles.divider} />
              <Text style={styles.label}>手動充電</Text>
              <Text style={styles.muted}>1 Lyraクレジットで{balance.percent_per_credit}%充電します。100%を超えた分は次回へ繰り越されます。</Text>
              <View style={styles.actions}>
                <PrimaryButton compact label={`1クレジットで${balance.percent_per_credit}%充電`} onPress={() => onCharge(1)} disabled={!canCharge || busy} />
                <PrimaryButton compact label={`${fullChargeCredits}クレジットで満充電`} onPress={() => onCharge(fullChargeCredits)} disabled={!canFullCharge || busy} variant="secondary" />
              </View>
              {!balance.can_charge ? <Text style={styles.warning}>この請求元では充電できません。</Text> : null}
              {totalPercent < 100 ? <Text style={styles.warning}>満充電まであと {formatPercent(100 - totalPercent)}% / {fullChargeCredits} クレジットです。</Text> : null}
              {balance.can_charge && balance.available_lyra_credits < fullChargeCredits && totalPercent < 100 ? <Text style={styles.warning}>利用可能な残高では満充電できません。</Text> : null}
            </>
          ) : null}
          <View style={styles.divider} />
          <Text style={styles.label}>トークルームをリセット</Text>
          {resetConfirming ? <>
            <Text style={styles.warning}>この会話を削除して最初から始めます。以前の会話は参照できなくなります。作品・脚本・採用済み画像・残高は残ります。{organizationScoped ? '共有組織では、他の編集者も以前の会話を参照できなくなります。' : ''}</Text>
            <View style={styles.actions}>
              <PrimaryButton compact label="会話をリセットする" onPress={onResetChat} disabled={resetBusy} />
              <PrimaryButton compact label="取り消し" onPress={() => setResetConfirming(false)} disabled={resetBusy} variant="secondary" />
            </View>
          </> : <PrimaryButton compact label="トークルームをリセット" onPress={() => setResetConfirming(true)} disabled={resetBusy} variant="secondary" />}
        </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

export function creditsNeededForFullCharge(balance: Pick<OrihimeBalance, 'balance_percent' | 'carry_percent' | 'percent_per_credit'>): number {
  return Math.max(1, Math.ceil((100 - balance.balance_percent - balance.carry_percent) / balance.percent_per_credit));
}

function formatPercent(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/u, '');
}

const styles = StyleSheet.create({
  actions: { gap: spacing.sm },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.58)', flex: 1, justifyContent: 'flex-end' },
  balanceButton: { alignItems: 'center', backgroundColor: colors.controlSurface, borderColor: colors.border, borderRadius: 18, borderWidth: 1, justifyContent: 'center', minHeight: 36, minWidth: 36 },
  balanceCard: { backgroundColor: colors.surfaceRaised, borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, gap: spacing.xs, padding: spacing.md },
  balanceLarge: { color: colors.inkStrong, fontSize: 22, fontWeight: '700' },
  carry: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  closeButton: { alignItems: 'center', height: 36, justifyContent: 'center', width: 36 },
  closeText: { color: colors.ink, fontSize: 26, lineHeight: 28 },
  divider: { backgroundColor: colors.border, height: 1 },
  gear: { color: colors.accent, fontSize: 16 },
  label: { color: colors.inkStrong, fontSize: 15, fontWeight: '700' },
  muted: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  settingCopy: { flex: 1, gap: spacing.xs },
  settingRow: { alignItems: 'center', flexDirection: 'row', gap: spacing.sm },
  scroll: { maxHeight: '92%' },
  scrollContent: { flexGrow: 1, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.canvasAlt, borderColor: colors.border, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, gap: spacing.md, padding: spacing.lg },
  title: { color: colors.inkStrong, fontSize: 19, fontWeight: '700' },
  titleRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  warning: { color: colors.warning, fontSize: 12, lineHeight: 18 },
});
