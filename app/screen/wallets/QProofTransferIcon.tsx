import React from 'react';
import Svg, { G, Path } from 'react-native-svg';

// Original QProof Figma arrow geometry (wallet-imgGroup1/2.svg), themed without its baked background.
export default function QProofTransferIcon({ sent, color, size = 18 }: { sent: boolean; color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="-1 -1 12 12" accessible={false}>
      <G rotation={sent ? 0 : 180} origin="5, 5">
        <Path d="M1 1H9V9 M1 9L9 1" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </G>
    </Svg>
  );
}
