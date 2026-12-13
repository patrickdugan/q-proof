import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { getWalletColor } from './qproofWalletColor';

export const QPROOF_GLOW_WIDTH = 2048;

/** Reuses the wallet's four precomposed Gaussian orbs so the light has no visible edge. */
export default function QProofGlow({
  width,
  height = width * 53.98 / 85.6,
  centerY = '50%',
  centerX = '50%',
  color = getWalletColor().glow,
  opacity = 1,
}: {
  width: number;
  height?: number;
  centerY?: number | '50%';
  centerX?: '50%' | '25%';
  color?: string;
  opacity?: number;
}) {
  return (
    <View pointerEvents="none" style={{
      position: 'absolute', left: centerX, top: centerY,
      width, height, marginLeft: -width / 2, marginTop: -height / 2, opacity,
    }}>
      <Image source={require('../img/qproof-lighting/card-orbs.png')} accessible={false}
        resizeMode="stretch" style={[StyleSheet.absoluteFill, { width, height, tintColor: color }]} />
    </View>
  );
}
