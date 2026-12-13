import React, { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';

/**
 * The same liquid-glass treatment as the wallet card, for tinted controls: a translucent tint
 * (drawn by the caller underneath), a soft specular bloom across the top, and a hairline rim that
 * is bright on the upper edge and fades around the sides. Colour-neutral so it works over any wallet tint.
 */
export default function QProofLiquidGlass({ radius, strength = 1 }: { radius: number; strength?: number }) {
  const id = 'liquid-' + useId().replace(/:/g, '');
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%">
        <Defs>
          <RadialGradient id={id + '-bloom'} cx="50%" cy="-10%" rx="75%" ry="95%">
            <Stop offset="0" stopColor="#ffffff" stopOpacity={0.42 * strength} />
            <Stop offset="0.55" stopColor="#ffffff" stopOpacity={0.1 * strength} />
            <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </RadialGradient>
          <LinearGradient id={id + '-depth'} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0.55" stopColor="#000000" stopOpacity="0" />
            <Stop offset="1" stopColor="#000000" stopOpacity={0.14 * strength} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" rx={radius} fill={'url(#' + id + '-bloom)'} />
        <Rect x="0" y="0" width="100%" height="100%" rx={radius} fill={'url(#' + id + '-depth)'} />
      </Svg>
      {/* The rim is a native border so it stays a crisp, unbroken hairline at every size. */}
      <View style={[styles.rim, { borderRadius: radius }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  rim: { ...StyleSheet.absoluteFill, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.28)' },
});
