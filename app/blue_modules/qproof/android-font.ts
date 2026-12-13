import React from 'react';
import { Platform, StyleSheet } from 'react-native';

import { usesNativeMainnetWallet } from './mainnet-build';

/**
 * Android draws text in Roboto, which made the Q-Proof screens look different from iOS (SF Pro): wider letters and
 * heavier semibold. The Android app registers Inter (res/font/inter.xml), the closest open match to SF Pro, and this
 * makes it the default for every Text and TextInput. A style that sets its own fontFamily (monospace addresses,
 * hashes) still wins. Imported first in index.js, before any screen renders; `react-native` reads these modules
 * lazily, so every later `Text` from 'react-native' is the wrapped one.
 */
const base = StyleSheet.create({ font: { fontFamily: 'Inter' } });

type Mod = { default: React.ComponentType<{ style?: unknown }> & Record<string, unknown> };

function withDefaultFont(mod: Mod, name: string) {
  const Original = mod.default;
  if (!Original || (Original as { __qproofFont?: boolean }).__qproofFont) return;
  const Wrapped = (props: { style?: unknown }) => React.createElement(Original, { ...props, style: [base.font, props.style] });
  Object.assign(Wrapped, Original, { displayName: name, __qproofFont: true });
  mod.default = Wrapped as unknown as Mod['default'];
}

if (usesNativeMainnetWallet && Platform.OS === 'android') {
  withDefaultFont(require('react-native/Libraries/Text/Text'), 'Text');
  withDefaultFont(require('react-native/Libraries/Components/TextInput/TextInput'), 'TextInput');
}
