import { RouteProp, useFocusEffect, useLocale, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import QProofBackdrop from '../../components/QProofBackdrop';
import QProofGlassPanel from './QProofGlassPanel';
import QProofPressable from './QProofPressable';
import QProofBrand from '../../components/icons/QProofBrand';
import Button from '../../components/Button';
import { useTheme } from '../../components/themes';
import { useSettings } from '../../hooks/context/useSettings';
import { useStorage } from '../../hooks/context/useStorage';
import loc from '../../loc';
import { continueToQProofKey } from '../../navigation/qproofOnboarding';
import { AddWalletStackParamList } from '../../navigation/AddWalletStack';
import SeedWords, { BACKUP_CARD_PADDING, BACKUP_CARD_RADIUS } from '../../components/SeedWords';
import { usesNativeMainnetWallet } from '../../blue_modules/qproof/mainnet-build';
import Animated from 'react-native-reanimated';
import { qproofEnter } from './qproofMotion';
import { useScreenProtect } from '../../hooks/useScreenProtect';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';

type RouteProps = RouteProp<AddWalletStackParamList, 'PleaseBackup'>;
type NavigationProp = NativeStackNavigationProp<AddWalletStackParamList, 'PleaseBackup'>;

const PleaseBackup: React.FC = () => {
  const { wallets } = useStorage();
  const [revealed, setRevealed] = useState(false);
  const { walletID } = useRoute<RouteProps>().params;
  const wallet = wallets.find(w => w.getID() === walletID)!;
  const navigation = useNavigation<NavigationProp>();
  const { isPrivacyBlurEnabled } = useSettings();
  const { colors, dark } = useTheme();
  const { direction } = useLocale();
  const { enableScreenProtect, disableScreenProtect } = useScreenProtect();

  const stylesHook = StyleSheet.create({
    flex: {
      backgroundColor: colors.elevated,
    },
    qproofCard: { backgroundColor: colors.cardSectionBackground, borderColor: colors.formBorder },
    pleaseText: {
      color: colors.foregroundColor,
      writingDirection: direction,
    },
  });

  const handleBackButton = useCallback(() => {
    // Q-Proof onboarding, step 2: once the Bitcoin words are written down, Q-proof the new wallet.
    if (usesNativeMainnetWallet && wallet?.type === HDSegwitBech32Wallet.type) {
      if (continueToQProofKey(navigation, walletID)) return true;
    }
    navigation.getParent()?.goBack();
    return true;
  }, [navigation, wallet, walletID]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackButton);

    return () => {
      subscription.remove();
    };
  }, [handleBackButton]);

  useFocusEffect(
    useCallback(() => {
      if (isPrivacyBlurEnabled) enableScreenProtect();
      return () => {
        setRevealed(false);
        disableScreenProtect();
      };
    }, [disableScreenProtect, enableScreenProtect, isPrivacyBlurEnabled]),
  );

  if (usesNativeMainnetWallet) {
    return (
      <View style={[styles.root, stylesHook.flex]}>
        <QProofBackdrop />
        <ScrollView contentContainerStyle={styles.backupContent} testID="PleaseBackupScrollView">
          <View style={styles.backupIntro}>
            <QProofBrand iconOnly width={34} dark={dark} />
            <Text style={[styles.backupTitle, { color: colors.foregroundColor }]}>Back up your wallet</Text>
            <Text style={[styles.backupDescription, { color: colors.alternativeTextColor }]}>Write these words down in order and keep them somewhere safe. You’ll need them to restore this Bitcoin wallet.</Text>
          </View>
          <Animated.View entering={qproofEnter(40, 8)}>
            <QProofGlassPanel dark={dark} style={[styles.qproofCard, stylesHook.qproofCard]}>
              <View style={styles.wordsHeader}>
                <Text style={[styles.wordsTitle, { color: colors.foregroundColor }]}>{revealed ? 'Recovery words' : 'Recovery words hidden'}</Text>
                <QProofPressable accessibilityRole="button" onPress={() => setRevealed(value => !value)} style={styles.reveal}>
                  <Text style={[styles.revealText, { color: colors.primary }]}>{revealed ? 'Hide' : 'Show'}</Text>
                </QProofPressable>
              </View>
              <SeedWords seed={wallet.getSecret()} qproofCard concealed={!revealed} />
            </QProofGlassPanel>
          </Animated.View>
          <Button testID="PleasebackupOk" onPress={handleBackButton} title="I’ve written them down" />
        </ScrollView>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.flex, stylesHook.flex]}
      testID="PleaseBackupScrollView"
      automaticallyAdjustContentInsets
      contentInsetAdjustmentBehavior="automatic"
    >
      <View style={styles.please}>
        <Text style={[styles.pleaseText, stylesHook.pleaseText]}>{loc.pleasebackup.text}</Text>
      </View>
      <View style={styles.list}>
        <SeedWords seed={wallet.getSecret()} />
      </View>
      <View style={styles.bottom}>
        <Button testID="PleasebackupOk" onPress={handleBackButton} title={loc.pleasebackup.ok} />
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
    justifyContent: 'space-around',
  },
  please: {
    flexGrow: 1,
    paddingHorizontal: 16,
  },
  list: {
    flexGrow: 8,
    marginTop: 14,
    paddingHorizontal: 16,
  },
  backupContent: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 16, paddingBottom: 36, gap: 20 },
  backupIntro: { gap: 8, paddingHorizontal: 4 },
  backupTitle: { fontSize: 28, fontWeight: '700', letterSpacing: -0.5 },
  backupDescription: { fontSize: 16, lineHeight: 23 },
  wordsHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 10 },
  wordsTitle: { fontSize: 19, fontWeight: '700' },
  reveal: { minHeight: 44, minWidth: 48, justifyContent: 'center', alignItems: 'center' },
  revealText: { fontSize: 16, fontWeight: '600' },
  qproofCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: BACKUP_CARD_RADIUS, padding: BACKUP_CARD_PADDING },
  bottom: {
    flexGrow: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pleaseText: {
    marginVertical: 16,
    fontSize: 16,
    fontWeight: '500',
  },
});

export default PleaseBackup;
