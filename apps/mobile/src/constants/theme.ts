import type { ViewStyle, TextStyle } from 'react-native';

export const colors = {
  // Space/lavender palette: surfaces stay opaque enough for readable controls.
  canvas: '#0B0814',
  canvasAlt: '#151025',
  surface: 'rgba(28, 20, 48, 0.92)',
  surfaceAlt: '#120D20',
  surfaceRaised: '#211835',
  field: '#1D1630',
  fieldFocus: '#291E43',
  controlSurface: '#31254D',
  controlSurfaceFocus: '#3D2E60',
  ink: '#E9E3F2',
  inkStrong: '#FFFDF8',
  // Active captions and placeholders remain readable on dark input surfaces.
  // Reserve mutedSoft/disabled for inactive controls, not input instructions.
  muted: '#C8C0D8',
  mutedSoft: '#9A8EAF',
  placeholder: '#D6CFE3',
  border: 'rgba(230, 194, 124, 0.34)',
  borderStrong: 'rgba(230, 194, 124, 0.34)',
  controlBorder: 'rgba(217, 199, 255, 0.52)',
  primary: '#E6C27C',
  primaryPressed: '#D6AA5D',
  primaryText: '#0B0814',
  secondary: '#8F6BFF',
  secondarySurface: 'rgba(68, 47, 116, 0.9)',
  accent: '#D9C7FF',
  warning: '#FFC107',
  warningSurface: 'rgba(255, 193, 7, 0.10)',
  danger: '#FF665C',
  dangerSurface: 'rgba(244, 67, 54, 0.12)',
  success: '#4CAF50',
  successSurface: 'rgba(76, 175, 80, 0.12)',
  info: '#00BCD4',
  infoSurface: 'rgba(0, 188, 212, 0.10)',
  disabled: '#7D8691'
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32
} as const;

export const radius = {
  sm: 6,
  md: 8
} as const;

export const shadow: ViewStyle = {
  shadowColor: '#000000',
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.28,
  shadowRadius: 22,
  elevation: 4
};

export const textStyles = {
  title: {
    color: colors.inkStrong,
    fontSize: 19,
    fontWeight: '700' as const,
    lineHeight: 24,
    letterSpacing: 0
  },
  sectionTitle: {
    color: colors.inkStrong,
    fontSize: 15,
    fontWeight: '700' as const,
    lineHeight: 21,
    letterSpacing: 0
  },
  body: {
    color: colors.ink,
    fontSize: 14,
    lineHeight: 21,
    letterSpacing: 0
  },
  caption: {
    color: colors.muted,
    fontSize: 12,
    lineHeight: 17,
    letterSpacing: 0
  }
} satisfies Record<string, TextStyle>;
