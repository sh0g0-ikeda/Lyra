import { Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius, spacing } from '@/constants/theme';
import type { AgentArtifact } from '@/lib/agentApi';
import type { OrihimeBalance } from '@/lib/orihimeApi';

interface Props {
  text: string;
  attachments: AgentArtifact[];
  balance: OrihimeBalance | null | undefined;
  editable: boolean;
  sendDisabled: boolean;
  attachDisabled: boolean;
  onTextChange: (text: string) => void;
  onSend: () => void;
  onAttach: () => void;
  onRemoveAttachment: (id: string) => void;
  onSettings: () => void;
}

export function AgentChatComposer(props: Props): React.JSX.Element {
  return <View style={styles.root}>
    {props.attachments.length > 0 ? <View style={styles.attachments}>
      {props.attachments.map((artifact) => <View key={artifact.id} style={styles.attachment}>
        {artifact.thumbnail_url ?? artifact.image_url
          ? <Image source={{ uri: artifact.thumbnail_url ?? artifact.image_url ?? '' }} style={styles.thumbnail} />
          : <Text style={styles.policy}>画像を添付済み</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel="添付画像を取り消す"
          onPress={() => props.onRemoveAttachment(artifact.id)} style={styles.remove}>
          <Text style={styles.removeText}>×</Text>
        </Pressable>
      </View>)}
    </View> : null}
    <View style={styles.row}>
      <Pressable accessibilityRole="button" accessibilityLabel="画像を添付"
        accessibilityState={{ disabled: props.attachDisabled }} disabled={props.attachDisabled}
        onPress={props.onAttach} style={[styles.iconButton, props.attachDisabled && styles.disabled]}>
        <Text style={styles.attach}>＋</Text>
      </Pressable>
      <TextInput value={props.text} onChangeText={props.onTextChange} placeholder="相談や編集したい内容を入力"
        placeholderTextColor={colors.muted} multiline style={styles.input} editable={props.editable} />
      <Pressable accessibilityRole="button" accessibilityLabel="送信"
        accessibilityState={{ disabled: props.sendDisabled }} disabled={props.sendDisabled}
        onPress={props.onSend} style={[styles.iconButton, styles.send, props.sendDisabled && styles.disabled]}>
        <Text style={styles.arrow}>➤</Text>
      </Pressable>
    </View>
    {props.balance === undefined || props.balance === null ? null :
      <Pressable accessibilityRole="button" accessibilityLabel="AI利用料金と自動チャージ設定" onPress={props.onSettings}>
        <Text style={styles.policy}>AI利用で残量を消費 · 自動チャージ{props.balance.auto_charge_enabled ? 'ON' : 'OFF'} · 1クレジット＝10%</Text>
      </Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  root: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  attach: { color: colors.ink, fontSize: 28 },
  send: { backgroundColor: colors.primary },
  arrow: { color: colors.primaryText, fontSize: 23, marginLeft: 2 },
  disabled: { opacity: 0.4 },
  input: { flex: 1, minHeight: 44, maxHeight: 124, color: colors.ink, borderColor: colors.border,
    borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm },
  policy: { color: colors.muted, fontSize: 10, lineHeight: 15, textAlign: 'center' },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.xs },
  attachment: { position: 'relative', paddingTop: 5, paddingRight: 5 },
  thumbnail: { width: 56, height: 56, borderRadius: radius.sm },
  remove: { position: 'absolute', top: 0, right: 0, backgroundColor: colors.surface, borderRadius: 12,
    borderColor: colors.border, borderWidth: 1, width: 24, height: 24, justifyContent: 'center', alignItems: 'center' },
  removeText: { color: colors.ink, fontSize: 18 },
});
