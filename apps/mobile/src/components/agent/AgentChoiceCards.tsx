import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing } from '@/constants/theme';
import type { AgentChoiceCard } from '@/lib/agentApi';
import { presentAssistantText } from '@/components/agent/presentAssistantText';

interface AgentChoiceCardsProps {
  cards: AgentChoiceCard[];
  busy: (cardId: string) => boolean;
  onChoose: (card: AgentChoiceCard, optionId: string) => void;
  isActive: (card: AgentChoiceCard) => boolean;
}

export function AgentChoiceCards({ cards, busy, onChoose, isActive }: AgentChoiceCardsProps): React.JSX.Element | null {
  if (cards.length === 0) return null;
  return (
    <View style={styles.cards}>
      {cards.map((card) => (
        <View key={card.id} style={styles.card}>
          <Text style={styles.prompt}>{presentAssistantText(card.prompt)}</Text>
          <View style={styles.options}>
            {card.options.map((option) => {
              const active = isActive(card);
              const selected = card.selected_option_id === option.id;
              return (
                <Pressable
                accessibilityLabel={presentAssistantText(option.label)}
                accessibilityRole="button"
                accessibilityState={{ disabled: !active || busy(card.id), selected }}
                disabled={!active || busy(card.id)}
                key={option.id}
                onPress={() => onChoose(card, option.id)}
                style={({ pressed }) => [styles.option, selected ? styles.optionSelected : null, pressed && active ? styles.optionPressed : null, (!active || busy(card.id)) && !selected ? styles.disabled : null]}
              >
                <Text style={[styles.optionLabel, selected ? styles.optionLabelSelected : null]}>{presentAssistantText(option.label)}</Text>
                {option.description === undefined ? null : <Text style={[styles.description, selected ? styles.descriptionSelected : null]}>{presentAssistantText(option.description)}</Text>}
                </Pressable>
              );
              })}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surfaceRaised, borderColor: colors.controlBorder, borderRadius: radius.md, borderWidth: 1, gap: spacing.sm, padding: spacing.md },
  cards: { gap: spacing.sm },
  description: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  disabled: { opacity: 0.45 },
  option: { backgroundColor: colors.controlSurface, borderColor: colors.border, borderRadius: radius.md, borderWidth: 1, gap: spacing.xs, padding: spacing.md },
  optionLabel: { color: colors.inkStrong, fontSize: 14, fontWeight: '700' },
  optionLabelSelected: { color: '#000000' },
  optionPressed: { backgroundColor: colors.controlSurfaceFocus, borderColor: colors.primary },
  optionSelected: { backgroundColor: '#D9C7FF', borderColor: '#D9C7FF' },
  options: { gap: spacing.sm },
  prompt: { color: colors.inkStrong, fontSize: 15, fontWeight: '700', lineHeight: 21 },
  descriptionSelected: { color: '#000000' },
});
