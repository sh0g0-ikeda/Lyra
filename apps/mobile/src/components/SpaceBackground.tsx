import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, RadialGradient, Stop } from 'react-native-svg';

// Static decoration only: visual depth without animation, touch targets, or accessibility noise.
const stars = [
  [5, 8, 0.5], [13, 24, 0.9], [22, 7, 0.55], [31, 42, 0.6], [41, 14, 0.8], [52, 30, 0.45], [61, 9, 0.75], [72, 21, 0.5], [83, 6, 0.85], [95, 29, 0.55],
  [8, 52, 0.8], [18, 69, 0.45], [27, 85, 0.7], [36, 59, 0.55], [47, 73, 0.9], [58, 48, 0.45], [66, 89, 0.65], [77, 65, 0.55], [87, 79, 0.8], [96, 55, 0.45],
  [3, 91, 0.55], [24, 36, 0.4], [44, 94, 0.55], [56, 18, 0.4], [70, 37, 0.7], [80, 47, 0.45], [91, 96, 0.55], [38, 3, 0.4],
] as const;

/** Decorative-only, static space field. It never receives input or accessibility focus. */
export function SpaceBackground(): React.JSX.Element {
  return <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={styles.layer}>
    <Svg height="100%" width="100%">
      <Defs>
        <RadialGradient cx="18%" cy="12%" id="violetNebula" r="66%"><Stop offset="0" stopColor="#D9C7FF" stopOpacity="0.2" /><Stop offset="0.42" stopColor="#8F6BFF" stopOpacity="0.1" /><Stop offset="1" stopColor="#0B0814" stopOpacity="0" /></RadialGradient>
        <RadialGradient cx="88%" cy="62%" id="lavenderNebula" r="62%"><Stop offset="0" stopColor="#8F6BFF" stopOpacity="0.16" /><Stop offset="0.5" stopColor="#D9C7FF" stopOpacity="0.06" /><Stop offset="1" stopColor="#0B0814" stopOpacity="0" /></RadialGradient>
        <RadialGradient id="goldGlow" r="50%"><Stop offset="0" stopColor="#E6C27C" stopOpacity="0.34" /><Stop offset="1" stopColor="#E6C27C" stopOpacity="0" /></RadialGradient>
      </Defs>
      <Circle cx="28%" cy="20%" fill="url(#violetNebula)" r="62%" />
      <Circle cx="78%" cy="66%" fill="url(#lavenderNebula)" r="58%" />
      <Circle cx="12%" cy="31%" fill="url(#goldGlow)" r="3.4%" />
      <Circle cx="73%" cy="16%" fill="url(#goldGlow)" r="2.8%" />
      <Circle cx="88%" cy="74%" fill="url(#goldGlow)" r="3.1%" />
      {stars.map(([cx, cy, r], index) => <Circle cx={`${cx}%`} cy={`${cy}%`} fill={index % 4 === 0 ? '#D9C7FF' : '#FFFDF8'} key={`${cx}-${cy}`} opacity={index % 3 === 0 ? 0.7 : 0.44} r={r} />)}
    </Svg>
  </View>;
}

const styles = StyleSheet.create({ layer: { ...StyleSheet.absoluteFill, overflow: 'hidden' } });
