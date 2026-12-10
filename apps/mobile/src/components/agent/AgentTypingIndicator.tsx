import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  StyleSheet,
  View,
} from "react-native";

import { colors, spacing } from "@/constants/theme";

/** A non-verbal, screen-reader-labelled execution state for active agent runs. */
export function AgentTypingIndicator(): React.JSX.Element {
  const [reducedMotion, setReducedMotion] = useState(false);
  const dots = useRef([
    new Animated.Value(0.35),
    new Animated.Value(0.35),
    new Animated.Value(0.35),
  ]).current;

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReducedMotion(enabled);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      dots.forEach((dot) => dot.setValue(1));
      return undefined;
    }
    const animation = Animated.loop(
      Animated.stagger(
        140,
        dots.map((dot) =>
          Animated.sequence([
            Animated.timing(dot, {
              toValue: 1,
              duration: 280,
              useNativeDriver: true,
            }),
            Animated.timing(dot, {
              toValue: 0.35,
              duration: 420,
              useNativeDriver: true,
            }),
          ]),
        ),
      ),
    );
    animation.start();
    return () => animation.stop();
  }, [dots, reducedMotion]);

  return (
    <View
      accessibilityLabel="OrihimeAIが入力中"
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
      style={styles.root}
    >
      <View style={styles.dots}>
        {dots.map((opacity, index) => (
          <Animated.Text key={index} style={[styles.dot, { opacity }]}>
            ●
          </Animated.Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignSelf: "flex-start",
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xs,
  },
  dots: { flexDirection: "row", gap: 3, minWidth: 40 },
  dot: { color: colors.primary, fontSize: 11 },
});
