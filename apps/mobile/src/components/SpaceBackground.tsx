import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Path, RadialGradient, Stop } from 'react-native-svg';

// Static decoration only: visual depth without animation, touch targets, or accessibility noise.
// Fixed positions avoid flicker on form edits; a dense, static sky has no animation cost.
const stars = Array.from({ length: 220 }, (_, index) => ({
  x: ((index * 613 + 47) % 997) / 10,
  y: ((index * 379 + 83) % 991) / 10,
  radius: index % 19 === 0 ? 1.45 : index % 5 === 0 ? 1 : 0.6,
  opacity: index % 7 === 0 ? 0.9 : index % 3 === 0 ? 0.66 : 0.4,
}));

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
      {stars.map((star, index) => <Circle cx={`${star.x}%`} cy={`${star.y}%`} fill={index % 11 === 0 ? '#E6C27C' : index % 4 === 0 ? '#D9C7FF' : '#FFFDF8'} key={index} opacity={star.opacity} r={star.radius} />)}
      <Svg height="100%" preserveAspectRatio="none" viewBox="0 0 100 100" width="100%">
        <Path d="M12 30.1V31.9M11.1 31H12.9M72 15.3V16.7M71.3 16H72.7M88 73.1V74.9M87.1 74H88.9" opacity="0.8" stroke="#FFF1CF" strokeWidth="0.15" />
      </Svg>
    </Svg>
  </View>;
}

const styles = StyleSheet.create({ layer: { ...StyleSheet.absoluteFill, overflow: 'hidden' } });
