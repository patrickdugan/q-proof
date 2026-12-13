import React, { forwardRef } from 'react';
import { Pressable, ScrollView, StyleProp, StyleSheet, Text, TextProps, View, ViewStyle } from 'react-native';
import QProofGlassPanel from '../screen/wallets/QProofGlassPanel';
import { qproofStyle } from './qproofStyle';
import QProofBackdrop from './QProofBackdrop';
import Ionicons from '@react-native-vector-icons/ionicons';

import BlueText from './BlueText';
import ListItem, { ListItemProps } from './ListItem';
import SafeAreaScrollView from './SafeAreaScrollView';
import { useTheme } from './themes';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';

export type SettingsIconName =
  | 'document'
  | 'block'
  | 'verified'
  | 'settings'
  | 'currency'
  | 'language'
  | 'security'
  | 'network'
  | 'tools'
  | 'about'
  | 'notifications'
  | 'lightning'
  | 'blockExplorer'
  | 'electrum'
  | 'licensing'
  | 'releaseNotes'
  | 'selfTest'
  | 'performance'
  | 'github'
  | 'search'
  | 'paperPlane'
  | 'key';

type IoniconsName = React.ComponentProps<typeof Ionicons>['name'];

interface IconConfig {
  name: IoniconsName;
  color: string;
  darkColor: string;
  backgroundColor: string;
}

const iconConfigs: Record<SettingsIconName, IconConfig> = {
  document: { name: 'document-text-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(0, 122, 255, 0.12)' },
  block: { name: 'cube-outline', color: '#673AB7', darkColor: '#D0BCFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  verified: { name: 'shield-checkmark-outline', color: '#0F9D58', darkColor: '#69F0AE', backgroundColor: 'rgba(52, 199, 89, 0.12)' },
  settings: { name: 'settings-outline', color: '#5F6368', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  currency: { name: 'cash-outline', color: '#0F9D58', darkColor: '#7EE0A4', backgroundColor: 'rgba(52, 199, 89, 0.12)' },
  language: { name: 'language-outline', color: '#F4B400', darkColor: '#FFD580', backgroundColor: 'rgba(255, 149, 0, 0.12)' },
  security: { name: 'shield-checkmark-outline', color: '#DB4437', darkColor: '#FF8E8E', backgroundColor: 'rgba(255, 59, 48, 0.12)' },
  network: { name: 'globe-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(0, 122, 255, 0.12)' },
  tools: { name: 'construct-outline', color: '#673AB7', darkColor: '#D0BCFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  about: { name: 'information-circle-outline', color: '#5F6368', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  notifications: { name: 'notifications-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  lightning: { name: 'flash-outline', color: '#F4B400', darkColor: '#FFD580', backgroundColor: 'rgba(255, 149, 0, 0.12)' },
  blockExplorer: { name: 'search-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(0, 122, 255, 0.12)' },
  electrum: { name: 'server-outline', color: '#0F9D58', darkColor: '#69F0AE', backgroundColor: 'rgba(52, 199, 89, 0.12)' },
  licensing: { name: 'shield-checkmark-outline', color: '#24292e', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  releaseNotes: { name: 'document-text-outline', color: '#9AA0AA', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  selfTest: { name: 'flask-outline', color: '#FC0D44', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  performance: { name: 'speedometer-outline', color: '#FC0D44', darkColor: '#FFFFFF', backgroundColor: 'rgba(142, 142, 147, 0.12)' },
  github: { name: 'logo-github', color: '#24292e', darkColor: '#FFFFFF', backgroundColor: 'rgba(24, 23, 23, 0.1)' },
  search: { name: 'search-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(0, 122, 255, 0.12)' },
  paperPlane: { name: 'paper-plane-outline', color: '#1A73E8', darkColor: '#82B1FF', backgroundColor: 'rgba(0, 122, 255, 0.12)' },
  key: { name: 'key-outline', color: '#0F9D58', darkColor: '#69F0AE', backgroundColor: 'rgba(52, 199, 89, 0.12)' },
};

const SettingsIcon: React.FC<{ name: SettingsIconName }> = ({ name }) => {
  const { dark } = useTheme();
  const config = iconConfigs[name];
  return (
    <View style={[styles.iconContainer, { backgroundColor: usesNativeMainnetWallet ? 'rgba(77, 165, 112, 0.12)' : config.backgroundColor }]} importantForAccessibility="no">
      <Ionicons name={config.name} size={20} color={usesNativeMainnetWallet ? (dark ? '#bce8cb' : '#176c36') : (dark ? config.darkColor : config.color)} />
    </View>
  );
};

export const SettingsListItem: React.FC<ListItemProps & { iconName?: SettingsIconName }> = ({
  iconName,
  containerStyle,
  leftAvatar,
  bottomDivider,
  ...rest
}) => (
  <ListItem
    {...rest}
    bottomDivider={usesNativeMainnetWallet ? false : bottomDivider}
    containerStyle={[styles.transparentBackground, containerStyle]}
    leftAvatar={
      iconName ? (
        <SettingsIcon name={iconName} />
      ) : usesNativeMainnetWallet && leftAvatar ? (
        // Custom icons (social logos) get the same tile as the built-in settings icons.
        <View style={[styles.iconContainer, styles.qproofIconTile]} importantForAccessibility="no">
          {leftAvatar}
        </View>
      ) : (
        leftAvatar
      )
    }
  />
);

// SafeAreaScrollView with the default top spacing settings screens use before their first section
export const SettingsScrollView = forwardRef<ScrollView, React.ComponentProps<typeof SafeAreaScrollView>>(
  ({ contentContainerStyle, style, ...rest }, ref) => {
    const { colors } = useTheme();
    // SafeAreaScrollView draws the soft top edge; this only adds the page backdrop behind it.
    const scroll = <SafeAreaScrollView ref={ref} {...rest} style={[usesNativeMainnetWallet && styles.transparent, style]}
      contentContainerStyle={[styles.scrollContent, contentContainerStyle]} />;
    if (!usesNativeMainnetWallet) return scroll;
    return <View style={[styles.shell, { backgroundColor: colors.background }]}>
      <QProofBackdrop glow />
      {scroll}
    </View>;
  },
);
SettingsScrollView.displayName = 'SettingsScrollView';

// Subdued explanation text used inside section bodies
export const SettingsFootnote: React.FC<TextProps> = ({ style, ...rest }) => {
  const { colors } = useTheme();
  return <Text style={[styles.footnote, { color: colors.alternativeTextColor }, style]} {...rest} />;
};

interface SettingsSectionProps {
  title?: string;
  headerRight?: React.ReactNode;
  onHeaderPress?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export const SettingsSection: React.FC<SettingsSectionProps> = ({ title, headerRight, onHeaderPress, containerStyle, children }) => {
  const { colors, dark } = useTheme();
  const stylesHook = StyleSheet.create({
    header: { backgroundColor: usesNativeMainnetWallet ? 'transparent' : colors.cardSectionHeaderBackground },
    headerText: { color: colors.foregroundColor },
    body: { backgroundColor: colors.cardSectionBackground },
  });

  const header =
    title || headerRight ? (
      <View style={[styles.header, stylesHook.header]}>
        {title ? <BlueText style={[styles.headerText, stylesHook.headerText]}>{title}</BlueText> : null}
        {headerRight}
      </View>
    ) : null;

  const content = (
    <>
      {onHeaderPress && header ? (
        <Pressable accessibilityRole="button" onPress={onHeaderPress} style={({ pressed }) => (pressed ? styles.headerPressed : undefined)}>
          {header}
        </Pressable>
      ) : (
        header
      )}
      <View style={!usesNativeMainnetWallet && stylesHook.body}>{children}</View>
    </>
  );
  return usesNativeMainnetWallet ? (
    <QProofGlassPanel dark={dark} style={[styles.card, styles.mainnetCard, { backgroundColor: colors.cardSectionBackground, borderColor: colors.lightBorder }, containerStyle]}>{content}</QProofGlassPanel>
  ) : <View style={[styles.card, containerStyle]}>{content}</View>;
};

const styles = StyleSheet.create({
  shell: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  mainnetCard: { marginHorizontal: qproofStyle.spacing.screen, marginBottom: qproofStyle.spacing.section },
  scrollContent: {
    paddingTop: 20,
  },
  footnote: {
    fontSize: 14,
    lineHeight: 20,
  },
  cardContent: {
    padding: 16,
  },
  listCard: {
    marginHorizontal: usesNativeMainnetWallet ? qproofStyle.spacing.screen : 16,
    marginTop: 16,
    marginBottom: 40,
    // SafeAreaFlatList injects bottom-inset padding into the content container; on a clipped,
    // background-colored card that padding shows as empty space inside the card, so cancel it
    paddingBottom: 0,
    borderRadius: usesNativeMainnetWallet ? qproofStyle.radius.card : 12,
    overflow: 'hidden',
  },
  card: {
    marginHorizontal: 16,
    marginBottom: 40,
    borderRadius: usesNativeMainnetWallet ? 20 : 12,
    overflow: 'hidden',
  },
  header: {
    paddingVertical: 16,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerText: {
    fontSize: 17,
    fontWeight: '600',
    flexShrink: 1,
  },
  headerPressed: {
    opacity: 0.75,
  },
  qproofIconTile: { backgroundColor: 'rgba(77, 165, 112, 0.12)' },
  iconContainer: {
    width: 28,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transparentBackground: {
    backgroundColor: 'transparent',
  },
});

// Shared styles for screens that build card content or FlatList-based cards themselves
export const settingsCardContent = styles.cardContent;
export const settingsListCard = styles.listCard;
export const settingsSectionHeaderText = styles.headerText;
