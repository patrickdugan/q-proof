import { Platform } from 'react-native';
import { StyleSheet } from 'react-native';
import { qproofInnerRadius } from './qproofCorners';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';

export const qproofStyle = {
  spacing: { inline: 8, group: 12, inset: 16, screen: 20, section: 24 },
  radius: { input: 16, card: 22, receive: 32, pill: 999 },
  size: { target: 44, action: 52, actionIcon: 17, menuIcon: 24 },
  type: { caption: 13, body: 16, action: 17, section: 20, title: 28 },
  surface: { dark: '#070a08', qrBlack: '#080a09', light: '#f5f7f5', accent: '#a7ff58' },
} as const;

export const qproofLayoutStyles = StyleSheet.create({
  action: { minHeight: qproofStyle.size.action, borderRadius: qproofStyle.radius.pill },
  input: { minHeight: qproofStyle.size.target, borderRadius: qproofStyle.radius.input },
});

export const qproofInputAccessoryRadius = qproofInnerRadius(qproofStyle.radius.input, 4, 1);

export const qproofBackground = (dark: boolean): string => dark ? qproofStyle.surface.dark : qproofStyle.surface.light;

/** Switch colours in the Q-Proof theme: the lime accent when on, instead of the stock iOS green. */
export const qproofSwitchColors = usesNativeMainnetWallet
  ? {
      trackColor: { false: '#2a332d', true: '#8fd64e' },
      ios_backgroundColor: '#2a332d',
      // Android otherwise paints the thumb in the Material teal accent.
      ...(Platform.OS === 'android' ? { thumbColor: '#f3f8ed' } : {}),
    }
  : {};
