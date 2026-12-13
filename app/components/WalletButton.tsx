import React from 'react';
import { ColorValue, DimensionValue, Image, ImageSourcePropType, StyleSheet, Text, Pressable, View } from 'react-native';
import { useLocale } from '@react-navigation/native';

import loc from '../loc';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import QProofPressable from '../screen/wallets/QProofPressable';
import QProofGlyph from './icons/QProofGlyph';
import { qproofInnerRadius } from './qproofCorners';
import { Theme, useTheme } from './themes';

interface ButtonDetails {
  image: ImageSourcePropType;
  title: string;
  explain: string;
  borderColorActive: keyof Theme['colors'];
}

interface WalletButtonProps {
  buttonType: keyof typeof buttonDetails;
  testID?: string;
  onPress: () => void;
  size: {
    width: DimensionValue | undefined;
    height: DimensionValue | undefined;
  };
  active: boolean;
}

const buttonDetails: Record<string, ButtonDetails> = {
  Bitcoin: {
    image: require('../img/addWallet/bitcoin.png'),
    title: loc.wallets.add_bitcoin,
    explain: loc.wallets.add_bitcoin_explain,
    borderColorActive: 'newBlue',
  },
  Vault: {
    image: require('../img/addWallet/vault.png'),
    title: loc.multisig.multisig_vault,
    explain: loc.multisig.multisig_vault_explain,
    borderColorActive: 'foregroundColor',
  },
  Lightning: {
    image: require('../img/addWallet/lightning.png'),
    title: loc.wallets.add_lightning,
    explain: loc.wallets.add_lightning_explain,
    borderColorActive: 'lnborderColor',
  },
  LightningArk: {
    image: require('../img/addWallet/lightning.png'),
    title: loc.wallets.add_lightning,
    explain: loc.wallets.add_lightning_explain + '\nPowered by Arkade',
    borderColorActive: 'lnborderColor',
  },
};

const WalletButton: React.FC<WalletButtonProps> = ({ buttonType, testID, onPress, size, active }) => {
  const details = buttonDetails[buttonType];
  const { colors } = useTheme();
  const { direction } = useLocale();
  const accent = usesNativeMainnetWallet ? colors.primary : colors[details.borderColorActive];
  const borderColor = active ? accent : colors.inputBorderColor;
  const WalletOptionPressable = usesNativeMainnetWallet ? QProofPressable : Pressable;
  const stylesHook = StyleSheet.create({
    buttonContainer: {
      borderColor: borderColor as ColorValue,
      backgroundColor: usesNativeMainnetWallet && active ? colors.cardSectionHeaderBackground : colors.cardSectionBackground,
      minWidth: size.width,
      minHeight: size.height,
      height: size.height,
    },
    textTitle: {
      color: (active ? accent : colors.foregroundColor) as ColorValue,
      fontWeight: 'bold',
      fontSize: 18,
      writingDirection: direction,
    },
    textExplain: {
      color: colors.alternativeTextColor,
      fontSize: 13,
      fontWeight: '500',
      writingDirection: direction,
    },
  });

  return (
    <WalletOptionPressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [pressed && styles.pressed, styles.touchable]}
    >
      <View style={[styles.container, stylesHook.buttonContainer]}>
        <View style={styles.content}>
          {usesNativeMainnetWallet && (buttonType === 'Bitcoin' || buttonType === 'Vault') ? (
            <View style={[styles.vector, { backgroundColor: colors.cardSectionHeaderBackground }]}>
              <QProofGlyph name={buttonType === 'Bitcoin' ? 'bitcoin' : 'vault'} color={colors.primary} size={24} />
            </View>
          ) : <Image style={styles.image} source={details.image} />}
          <View style={styles.textContainer}>
            <Text style={stylesHook.textTitle}>{details.title}</Text>
            <Text style={stylesHook.textExplain}>{details.explain}</Text>
          </View>
        </View>
      </View>
    </WalletOptionPressable>
  );
};

const styles = StyleSheet.create({
  touchable: {
    flex: 1,
    marginBottom: 8,
  },
  container: {
    borderWidth: 1.5,
    borderRadius: 18,
  },
  content: {
    marginHorizontal: 16,
    marginVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  image: {
    width: 34,
    height: 34,
    marginRight: 10,
    borderRadius: qproofInnerRadius(18, 10, 1.5),
  },
  vector: { width: 36, height: 36, marginRight: 12, alignItems: 'center', justifyContent: 'center', borderRadius: qproofInnerRadius(18, 10, 1.5) },
  textContainer: {
    flex: 1,
  },
  pressed: {
    opacity: 0.6,
  },
});

export default WalletButton;
