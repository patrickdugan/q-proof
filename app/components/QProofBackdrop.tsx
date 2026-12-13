import React, { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import LinearGradient from 'react-native-linear-gradient';
import { qproofBackground, qproofStyle } from './qproofStyle';
import { useTheme } from './themes';
import QProofGlow, { QPROOF_GLOW_WIDTH } from './QProofGlow';

export default function QProofBackdrop({ glow = false, receiveSize, wide = false, glowColor, headerHeight = 0 }: {
  glow?: boolean; receiveSize?: number; wide?: boolean; glowColor?: string; headerHeight?: number;
}) {
  const { dark } = useTheme();
  const base = dark && receiveSize !== undefined ? qproofStyle.surface.qrBlack : qproofBackground(dark);
  const id = 'qproof-page-' + useId().replace(/:/g, '');
  // On the black dark theme every page carries a faint green backglow; light pages stay plain unless asked.
  const showGlow = glow || dark;
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { backgroundColor: base, overflow: 'hidden' }]}>
      {receiveSize !== undefined && <>
        <QProofGlow width={QPROOF_GLOW_WIDTH * 1.4} centerX={wide ? '25%' : '50%'}
          centerY={wide ? '50%' : headerHeight + 32 + receiveSize / 2} opacity={dark ? 1 : 0.52}
          {...(glowColor ? { color: glowColor } : {})} />
        {/* A soft scrim keeps the title legible without drawing a line where the header ends. */}
        <LinearGradient
          colors={[`${base}d9`, `${base}8c`, `${base}33`, `${base}00`]}
          locations={[0, 0.35, 0.7, 1]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={[styles.receiveHeaderFade, { height: headerHeight + 72 }]}
        />
      </>}
      {showGlow && receiveSize === undefined && glowColor && dark && (
        <QProofGlow width={QPROOF_GLOW_WIDTH * 1.1} centerY={headerHeight + 190} color={glowColor} opacity={0.32} />
      )}
      {showGlow && receiveSize === undefined && headerHeight === 0 && (
        // The header above is painted in the base colour, so the light fades out before it reaches the header edge.
        <LinearGradient colors={[base, `${base}cc`, `${base}00`]} locations={[0, 0.35, 1]}
          start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 1 }} style={[styles.receiveHeaderFade, { height: 110, zIndex: 1 }]} />
      )}
      {showGlow && receiveSize === undefined && !glowColor && <Svg width="100%" height="100%" viewBox="0 0 400 800" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id={id} gradientUnits="userSpaceOnUse" cx="200" cy="236" rx="264" ry="228">
            <Stop offset="0" stopColor={dark ? '#6fbf45' : '#9dd182'} stopOpacity={dark ? .13 : .28} />
            <Stop offset=".6" stopColor={dark ? '#3f8a4c' : '#afdcb3'} stopOpacity={dark ? .055 : .16} />
            <Stop offset="1" stopColor={dark ? '#356d42' : '#afdcb3'} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect width="400" height="800" fill={`url(#${id})`} />
      </Svg>}
    </View>
  );
}


const styles = StyleSheet.create({
  receiveHeaderFade: { position: 'absolute', top: 0, left: 0, right: 0, height: 96 },
});
