import React, { useEffect, useId } from 'react';
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import { Animated, Platform, requireNativeComponent, StyleSheet, View, ViewProps } from 'react-native';
import Svg, { Circle, Defs, FeGaussianBlur, Filter, G, Path, Text } from 'react-native-svg';

const NativeScrollMask = Platform.OS === 'ios'
  ? requireNativeComponent<ViewProps & { fadeHeight: number }>('QProofScrollMask')
  : null;

/**
 * Soft top edge for scrolling pages. Once content scrolls, its top edge fades out to transparent, so the page
 * background behind it always shows through unchanged and nothing is cut on a hard line. At rest nothing fades.
 *
 * `top` is how far the scroll view reaches under a native header (large titles, search bars). The alpha mask
 * starts at the scroll view's own top edge, so in that case a veil in the page colour is drawn at the header's
 * edge instead.
 */
export function QProofSoftTop({ scrolled, top = 0, veilColor, children, fade = 40 }: {
  scrolled: boolean; top?: number; veilColor: string; children: React.ReactNode; fade?: number;
}) {
  if (!NativeScrollMask || top > 1) {
    return (
      <View style={styles.fill}>
        {children}
        <QProofTopFade visible={scrolled} color={veilColor} top={top} height={fade} />
      </View>
    );
  }
  return <NativeScrollMask fadeHeight={scrolled ? fade : 0} style={styles.fill}>{children}</NativeScrollMask>;
}

export function QProofScrollFade({ height, children }: { height: number; children: React.ReactNode }) {
  return NativeScrollMask
    ? <NativeScrollMask fadeHeight={height} style={styles.fill}>{children}</NativeScrollMask>
    : <View style={styles.fill}>{children}</View>;
}

/**
 * A soft veil under the header that appears only once content scrolls beneath it, so rows dissolve into the
 * header instead of being cut on a hard line, while nothing is faded at rest.
 */
export function QProofTopFade({ visible, color, height = 40, top = 0 }: { visible: boolean; color: string; height?: number; top?: number }) {
  const shown = useSharedValue(visible ? 1 : 0);
  useEffect(() => { shown.value = withTiming(visible ? 1 : 0, { duration: 180 }); }, [visible, shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  const solid = color.length === 7 ? color : color.slice(0, 7);
  return (
    <Reanimated.View pointerEvents="none" style={[styles.topFade, { height, top }, style]}>
      <LinearGradient colors={[solid, `${solid}d0`, `${solid}66`, `${solid}00`]} locations={[0, 0.3, 0.65, 1]}
        style={StyleSheet.absoluteFill} />
    </Reanimated.View>
  );
}

/** Only the title and controls are blurred. The pixels behind them remain sharp. */
export function QProofBlurredWalletHeader({ width, label, opacity }: {
  width: number;
  label: string;
  opacity: Animated.AnimatedInterpolation<number>;
}) {
  const blur = 'wallet-header-' + useId().replace(/:/g, '');
  const addX = width - 66;
  const menuX = width - 22;
  return (
    <Animated.View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
      style={[styles.blurred, { opacity }]}>
      <Svg width={width + 12} height={56} viewBox={`-6 -6 ${width + 12} 56`} accessible={false}>
        <Defs>
          <Filter id={blur} x="-20%" y="-30%" width="140%" height="160%">
            <FeGaussianBlur stdDeviation={2.6} />
          </Filter>
        </Defs>
        <G filter={`url(#${blur})`}>
          <Text x={0} y={29} fill="#f3f8ed" fontSize={22} fontWeight="600" letterSpacing={-0.5}>{label}</Text>
          <Circle cx={addX} cy={22} r={18.5} fill="#25362b" stroke="#4d624f" strokeWidth={0.5} />
          <Circle cx={menuX} cy={22} r={18.5} fill="#25362b" stroke="#4d624f" strokeWidth={0.5} />
          <Path d={`M${addX} 15v14m-7-7h14`} stroke="#f3f8ed" strokeLinecap="round" strokeWidth={1.7} />
          {[-6.5, 0, 6.5].map(offset => <Circle key={offset} cx={menuX + offset} cy={22} r={1.7} fill="#f3f8ed" />)}
        </G>
      </Svg>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  blurred: { position: 'absolute', top: -6, left: -6 },
  topFade: { position: 'absolute', top: 0, left: 0, right: 0 },
});
