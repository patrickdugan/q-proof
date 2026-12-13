import { Platform, PlatformColor } from 'react-native';

import navigationStyle from '../../components/navigationStyle';
import type { Theme } from '../../components/themes';
import { isIOS26OrHigher } from '../../blue_modules/environment';
import { usesNativeMainnetWallet } from '../../blue_modules/qproof/mainnet-build';
import { qproofBackground } from '../../components/qproofStyle';

// Consistent header configuration for all settings screens
export const getSettingsHeaderOptions = (title: string, theme: Theme) => {
  if (isIOS26OrHigher && !usesNativeMainnetWallet) {
    return {
      title,
      headerLargeTitle: true,
      headerLargeTitleShadowVisible: true,
      headerBackButtonDisplayMode: 'minimal' as const,
    };
  }
  // Use PlatformColor for iOS to match the system label color, fallback to theme color.
  // react-navigation types the color as `string`, but the native side accepts any ColorValue —
  // stringifying an OpaqueColorValue would break it at runtime, hence the cast.
  const titleColor = (Platform.OS === 'ios' ? PlatformColor('label') : theme.colors.foregroundColor) as string;
  return {
    title,
    headerBackButtonDisplayMode: usesNativeMainnetWallet ? 'minimal' as const : 'default' as const,
    headerTitleStyle: {
      color: titleColor,
    },
    headerStyle: {
      backgroundColor: usesNativeMainnetWallet ? qproofBackground(theme.dark) : theme.colors.background,
    },
  };
};

export const createSettingsScreenOptions = (theme: Theme) => (title: string) =>
  isIOS26OrHigher && !usesNativeMainnetWallet ? getSettingsHeaderOptions(title, theme) : navigationStyle(getSettingsHeaderOptions(title, theme))(theme);
