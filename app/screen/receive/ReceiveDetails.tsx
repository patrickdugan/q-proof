import Clipboard from '@react-native-clipboard/clipboard';
import useScreenMenuActions from '../../hooks/useScreenMenuActions';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigation, RouteProp, useFocusEffect, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BackHandler, Platform, useWindowDimensions, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import Animated, { Layout, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { useHeaderHeight } from '@react-navigation/elements';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Share from 'react-native-share';
import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import { fiatToBTC, satoshiToBTC } from '../../blue_modules/currency';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../../blue_modules/hapticFeedback';
import { majorTomToGroundControl, tryToObtainPermissions } from '../../blue_modules/notifications';
import AddressLabelBadge from '../../components/AddressLabelBadge';
import BlueButtonLink from '../../components/BlueButtonLink';
import BlueCard from '../../components/BlueCard';
import BlueText from '../../components/BlueText';
import DeeplinkSchemaMatch from '../../class/deeplink-schema-match';
import presentAlert from '../../components/Alert';
import Button from '../../components/Button';
import CopyTextToClipboard, { CopyTextToClipboardHandle } from '../../components/CopyTextToClipboard';
import HandOffComponent from '../../components/HandOffComponent';
import QRCode, { QPROOF_QR_BACKGROUND } from '../../components/QRCode';
import { usesNativeMainnetWallet } from '../../blue_modules/qproof/mainnet-build';
import SegmentedControl from '../../components/SegmentedControl';
import { useTheme } from '../../components/themes';
import { TransactionPendingIconBig } from '../../components/TransactionPendingIconBig';
import { HandOffActivityType } from '../../components/types';
import { useSettings } from '../../hooks/context/useSettings';
import { useStorage } from '../../hooks/context/useStorage';
import loc, { formatBalance } from '../../loc';
import { BitcoinUnit, Chain } from '../../models/bitcoinUnits';
import { ReceiveDetailsStackParamList } from '../../navigation/ReceiveDetailsStackParamList';
import { SuccessView } from '../send/success';
import { BlueSpacing40 } from '../../components/BlueSpacing';
import { BlueLoading } from '../../components/BlueLoading';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';

import QProofBackdrop from '../../components/QProofBackdrop';
import { getWalletColor } from '../../components/qproofWalletColor';
import { qproofLayout } from '../wallets/qproofMotion';
import QProofGlyph from '../../components/icons/QProofGlyph';
import { qproofBackground, qproofStyle } from '../../components/qproofStyle';
import { qproofInnerRadius } from '../../components/qproofCorners';
import { qproofCompress, qproofEaseOut, qproofRelease, qproofRevealQR } from '../wallets/qproofMotion';
import { withShadowKey } from '../../blue_modules/qproof/custody-store';
import { readWalletKey } from '../../blue_modules/qproof/wallet-key';

const segmentControlValues = [loc.wallets.details_address, loc.bip47.payment_code];

// Tappable receive card layout constants. Kept in one place because the QR
// size depends on subtracting all the surrounding paddings/margins.
const CARD_HORIZONTAL_MARGIN = 24;
const CARD_INTERNAL_PADDING = 6;
const QR_CARD_PADDING = 6;
const RECEIVE_CARD_RADIUS = qproofStyle.radius.receive;
const QR_FRAME_RADIUS = qproofInnerRadius(RECEIVE_CARD_RADIUS, CARD_INTERNAL_PADDING);
const QR_SURFACE_RADIUS = qproofInnerRadius(QR_FRAME_RADIUS, QR_CARD_PADDING);
const MAX_QR_SIZE = 500;
const MIN_QR_SIZE = 120;
const QR_SCROLL_RESERVED_WIDTH = (CARD_HORIZONTAL_MARGIN + CARD_INTERNAL_PADDING + QR_CARD_PADDING) * 2;
const QR_PORTRAIT_HEIGHT_FRACTION = 0.44;
const QR_LANDSCAPE_HEIGHT_FRACTION = 0.52;
const QR_WIDTH_USE_FRACTION = 0.92;

const QR_STAGGER_GRID = 5;
const QR_TILE_STEP_MS = 26;

const receiveAuxStyles = StyleSheet.create({
  qrRevealTile: {
    position: 'absolute',
  },
  qrStaggerHost: {
    overflow: 'hidden',
  },
});

type QrRevealTileProps = {
  width: number;
  height: number;
  left: number;
  top: number;
  maskColor: string;
  delayMs: number;
  runKey: string;
};

const QrRevealTile: React.FC<QrRevealTileProps> = ({ width, height, left, top, maskColor, delayMs, runKey }) => {
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = 1;
    opacity.value = withDelay(delayMs, withTiming(0, { duration: 180, easing: qproofEaseOut, reduceMotion: ReduceMotion.System }));
  }, [runKey, delayMs, opacity]);
  const tileStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[receiveAuxStyles.qrRevealTile, { left, top, width, height, backgroundColor: maskColor }, tileStyle]}
    />
  );
};

type QrStaggerRevealProps = {
  size: number;
  maskColor: string;
  runKey: string;
  children: React.ReactNode;
};

const QrStaggerReveal: React.FC<QrStaggerRevealProps> = ({ size, maskColor, runKey, children }) => {
  const reduceMotion = useReducedMotion();
  const g = QR_STAGGER_GRID;
  const qx = Math.floor(size / g);
  const extraX = size - qx * g;
  const qy = Math.floor(size / g);
  const extraY = size - qy * g;
  const tileW = (c: number) => (c === g - 1 ? qx + extraX : qx);
  const tileH = (r: number) => (r === g - 1 ? qy + extraY : qy);
  const left = (c: number) => c * qx;
  const top = (r: number) => r * qy;

  return (
    <View style={[receiveAuxStyles.qrStaggerHost, { width: size, height: size }]}>
      {children}
      {!reduceMotion && Array.from({ length: g * g }, (_, i) => {
        const row = Math.floor(i / g);
        const col = i % g;
        return (
          <QrRevealTile
            key={`${runKey}-${i}`}
            width={tileW(col)}
            height={tileH(row)}
            left={left(col)}
            top={top(row)}
            maskColor={maskColor}
            delayMs={(row + col) * QR_TILE_STEP_MS}
            runKey={runKey}
          />
        );
      })}
    </View>
  );
};

type NavigationProps = NativeStackNavigationProp<ReceiveDetailsStackParamList, 'ReceiveDetails'>;
type RouteProps = RouteProp<ReceiveDetailsStackParamList, 'ReceiveDetails'>;

const computeQrSize = (width: number, height: number) => {
  const heightCap = height * (height > width ? QR_PORTRAIT_HEIGHT_FRACTION : QR_LANDSCAPE_HEIGHT_FRACTION);
  const widthCap = (width - QR_SCROLL_RESERVED_WIDTH) * QR_WIDTH_USE_FRACTION;
  return Math.round(Math.max(MIN_QR_SIZE, Math.min(heightCap, widthCap, MAX_QR_SIZE)));
};

const ReceiveDetails = () => {
  const { width, height } = useWindowDimensions();
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const route = useRoute<RouteProps>();
  const { walletID, address } = route.params;
  const { wallets, saveToDisk, sleep, fetchAndSaveWalletTransactions, addressMetadata } = useStorage();
  const { isElectrumDisabled } = useSettings();
  const { colors, dark } = useTheme();
  const isDarkTheme = useColorScheme() === 'dark';
  const [customLabel, setCustomLabel] = useState('');
  const [customAmount, setCustomAmount] = useState('');
  const [customUnit, setCustomUnit] = useState<BitcoinUnit>(BitcoinUnit.BTC);
  const [bip21encoded, setBip21encoded] = useState('');
  const [isCustom, setIsCustom] = useState(false);
  const [showPendingBalance, setShowPendingBalance] = useState(false);
  const [showConfirmedBalance, setShowConfirmedBalance] = useState(false);
  const [showAddress, setShowAddress] = useState(false);
  const [currentTab, setCurrentTab] = useState(segmentControlValues[0]);
  const { goBack, setParams, navigate } = useNavigation<NavigationProps>();
  const [intervalMs, setIntervalMs] = useState(5000);
  const [eta, setEta] = useState('');
  const [initialConfirmed, setInitialConfirmed] = useState(0);
  const [initialUnconfirmed, setInitialUnconfirmed] = useState(0);
  const [displayBalance, setDisplayBalance] = useState('');
  const wallet = walletID ? wallets.find(w => w.getID() === walletID) : undefined;
  // Q-Proof: payment requests carry this wallet's shadow key fingerprint, so a Q-Proof sender can name it in the
  // Type C custody link and the received bitcoin stays Q-Proof.
  const [shadowKeyId, setShadowKeyId] = useState<string | null>(null);
  useEffect(() => {
    if (!walletID || !usesNativeMainnetWallet) return;
    readWalletKey(walletID).then(k => setShadowKeyId(k?.key_id ?? null)).catch(() => setShadowKeyId(null));
  }, [walletID]);
  const requestURI = withShadowKey(bip21encoded, shadowKeyId);
  const isBIP47Enabled = wallet?.isBIP47Enabled();
  const walletGlow = usesNativeMainnetWallet && wallet
    ? getWalletColor(wallet.qproofWalletColor, wallets.filter(item => item.chain === Chain.ONCHAIN).indexOf(wallet)).glow
    : undefined;
  const wide = width > height;
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const availableHeight = (measuredHeight ? measuredHeight - (usesNativeMainnetWallet ? headerHeight : 0) : height - headerHeight) - insets.bottom;
  const receiveHeightReserve = (wide ? 108 : 232) + (isBIP47Enabled ? 40 : 0);
  const qrCodeSize = usesNativeMainnetWallet
    ? Math.round(Math.max(100, Math.min(
        computeQrSize(wide ? width * 0.56 : width, wide ? width : height),
        availableHeight - receiveHeightReserve - (isCustom ? 28 : 0),
      )))
    : computeQrSize(width, height);

  const paymentCodeString = useMemo(() => (wallet && 'getBIP47PaymentCode' in wallet && wallet.getBIP47PaymentCode()) || '', [wallet]);

  /** Dark: theme input surface (#262626) reads softer than pure elevated / system gray 6. Light: iOS-style grouped background. */
  const cardBackgroundColor = isDarkTheme ? colors.inputBackgroundColor : '#F2F2F7';

  const stylesHook = StyleSheet.create({
    root: {
      backgroundColor: usesNativeMainnetWallet ? (dark ? qproofStyle.surface.qrBlack : qproofBackground(false)) : colors.elevated,
    },
    amount: {
      color: colors.foregroundColor,
    },
    label: {
      color: colors.foregroundColor,
    },
    receiveCard: {
      backgroundColor: usesNativeMainnetWallet ? (dark ? 'rgba(13, 30, 18, 0.85)' : '#edf6e9') : cardBackgroundColor,
    },
    /** Total width: QR + white card padding + gray card horizontal padding (each side). */
    receiveCardColumn: {
      width: qrCodeSize + QR_CARD_PADDING * 2 + CARD_INTERNAL_PADDING * 2,
    },
    bip47NotFound: {
      color: colors.foregroundColor,
    },
    qrPlaceholderFill: {
      backgroundColor: isDarkTheme ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
    },
  });

  const copyRef = useRef<CopyTextToClipboardHandle>(null);
  useScreenMenuActions({
    copyAddress:
      showAddress && currentTab === segmentControlValues[0] && !!address
        ? () => {
            Clipboard.setString(address);
            triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
          }
        : undefined,
  });
  const pressScale = useSharedValue(1);
  const pressAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }],
  }));
  const handlePressIn = useCallback(() => {
    pressScale.value = qproofCompress(0.981);
  }, [pressScale]);
  const handlePressOut = useCallback(() => {
    pressScale.value = qproofRelease();
  }, [pressScale]);
  const handleCardPress = useCallback(() => {
    triggerHapticFeedback(HapticFeedbackTypes.ImpactLight);
    copyRef.current?.copy({ suppressHaptic: true });
  }, []);

  const setAddressBIP21Encoded = useCallback(
    (addr: string) => {
      const newBip21encoded = DeeplinkSchemaMatch.bip21encode(addr);
      setParams({ address: addr });
      setBip21encoded(newBip21encoded);
      setShowAddress(true);
    },
    [setParams],
  );

  const obtainWalletAddress = useCallback(async () => {
    console.debug('ReceiveDetails - componentDidMount');
    // this function should only be called when wallet exists
    if (!wallet) {
      console.warn('Wallet not found');
      return;
    }
    if (address) {
      try {
        await tryToObtainPermissions();
        majorTomToGroundControl([address], [], []);
      } catch (error) {
        console.error('Error obtaining notifications permissions:', error);
      }
      return;
    }

    let newAddress;
    if (wallet.chain === Chain.ONCHAIN) {
      try {
        if (!isElectrumDisabled) newAddress = await Promise.race([wallet.getAddressAsync(), sleep(1000)]);
      } catch (error) {
        console.warn('Error fetching wallet address (ONCHAIN):', error);
      }
      if (newAddress === undefined) {
        if ('_getExternalAddressByIndex' in wallet) {
          newAddress = wallet._getExternalAddressByIndex(wallet.getNextFreeAddressIndex());
        } else {
          newAddress = wallet.getAddress();
        }
      } else {
        saveToDisk(); // caching whatever getAddressAsync() generated internally
      }
    } else {
      try {
        await Promise.race([wallet.getAddressAsync(), sleep(1000)]);
        newAddress = wallet.getAddress();
      } catch (error) {
        console.warn('Error fetching wallet address (OFFCHAIN):', error);
      }
      if (newAddress === undefined) {
        console.warn('either sleep expired or getAddressAsync threw an exception');
        newAddress = wallet.getAddress();
      } else {
        saveToDisk(); // caching whatever getAddressAsync() generated internally
      }
    }

    if (!newAddress) {
      presentAlert({ title: loc.errors.error, message: loc.receive.address_not_found });
      return;
    }

    setAddressBIP21Encoded(newAddress);

    try {
      await tryToObtainPermissions();
      majorTomToGroundControl([newAddress], [], []);
    } catch (error) {
      console.error('Error obtaining notifications permissions:', error);
    }
  }, [wallet, saveToDisk, address, setAddressBIP21Encoded, isElectrumDisabled, sleep]);

  useEffect(() => {
    if (showConfirmedBalance) {
      triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
    }
  }, [showConfirmedBalance]);

  useEffect(() => {
    if (address && !isCustom) {
      setAddressBIP21Encoded(address);
    }
  }, [address, isCustom, setAddressBIP21Encoded]);

  // Derived read: the label sheet mutates addressMetadata in place, and saving re-renders this screen.
  const addressLabel = address ? (addressMetadata[address]?.label ?? '') : '';

  const navigateToAddressLabel = useCallback(() => {
    if (!address) return;
    navigate('ReceiveAddressLabel', { address });
  }, [address, navigate]);

  // re-fetching address balance periodically
  useEffect(() => {
    console.debug('receive/details - useEffect');

    const intervalId = setInterval(async () => {
      try {
        const decoded = DeeplinkSchemaMatch.bip21decode(bip21encoded);
        const addressToUse = address || decoded.address;
        if (!addressToUse) return;

        console.debug('checking address', addressToUse, 'for balance...');
        const balance = await BlueElectrum.getBalanceByAddress(addressToUse);
        console.debug('...got', balance);

        if (balance.unconfirmed > 0) {
          if (initialConfirmed === 0 && initialUnconfirmed === 0) {
            setInitialConfirmed(balance.confirmed);
            setInitialUnconfirmed(balance.unconfirmed);
            setIntervalMs(25000);
            triggerHapticFeedback(HapticFeedbackTypes.ImpactHeavy);
          }

          const txs = await BlueElectrum.getMempoolTransactionsByAddress(addressToUse);
          const tx = txs.pop();
          if (tx) {
            const rez = await BlueElectrum.multiGetTransactionByTxid([tx.tx_hash], true, 10);
            if (rez[tx.tx_hash] && rez[tx.tx_hash].vsize) {
              const satPerVbyte = Math.round(tx.fee / rez[tx.tx_hash].vsize);
              const fees = await BlueElectrum.estimateFees();
              if (satPerVbyte >= fees.fast) {
                setEta(loc.formatString(loc.transactions.eta_10m));
              } else if (satPerVbyte >= fees.medium) {
                setEta(loc.formatString(loc.transactions.eta_3h));
              } else {
                setEta(loc.formatString(loc.transactions.eta_1d));
              }
            }
          }

          setDisplayBalance(
            loc.formatString(loc.transactions.pending_with_amount, {
              amt1: formatBalance(balance.unconfirmed, BitcoinUnit.LOCAL_CURRENCY, true).toString(),
              amt2: formatBalance(balance.unconfirmed, BitcoinUnit.BTC, true).toString(),
            }),
          );
          setShowPendingBalance(true);
          setShowAddress(false);
        } else if (balance.unconfirmed === 0 && initialUnconfirmed !== 0) {
          // now, handling a case when unconfirmed == 0, but in past it wasnt (i.e. it changed while user was
          // staring at the screen)
          const balanceToShow = balance.confirmed - initialConfirmed;

          if (balanceToShow > 0) {
            // address has actually more coins than initially, so we definitely gained something
            setShowConfirmedBalance(true);
            setShowPendingBalance(false);
            setShowAddress(false);
            setDisplayBalance(
              loc.formatString(loc.transactions.received_with_amount, {
                amt1: formatBalance(balanceToShow, BitcoinUnit.LOCAL_CURRENCY, true).toString(),
                amt2: formatBalance(balanceToShow, BitcoinUnit.BTC, true).toString(),
              }),
            );
            if (walletID) {
              fetchAndSaveWalletTransactions(walletID);
            }
          } else {
            // rare case, but probable. transaction evicted from mempool (maybe cancelled by the sender)
            setShowConfirmedBalance(false);
            setShowPendingBalance(false);
            setShowAddress(true);
          }
        }
      } catch (error) {
        console.debug('Error checking balance:', error);
      }
    }, intervalMs);

    return () => clearInterval(intervalId);
  }, [bip21encoded, address, initialConfirmed, initialUnconfirmed, intervalMs, fetchAndSaveWalletTransactions, walletID]);

  useEffect(() => {
    const handleBackButton = () => {
      goBack();
      return true;
    };

    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackButton);
    return () => subscription.remove();
  }, [goBack]);

  const renderConfirmedBalance = () => {
    return (
      <View style={styles.scrollBody}>
        {isCustom && (
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {customLabel}
          </BlueText>
        )}
        <SuccessView />
        <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
          {displayBalance}
        </BlueText>
      </View>
    );
  };

  const renderPendingBalance = () => {
    return (
      <View style={styles.scrollBody}>
        {isCustom && (
          <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
            {customLabel}
          </BlueText>
        )}
        <TransactionPendingIconBig />
        <BlueSpacing40 />
        <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
          {displayBalance}
        </BlueText>
        <BlueText style={[styles.label, stylesHook.label]} numberOfLines={1}>
          {eta}
        </BlueText>
      </View>
    );
  };

  const toBalancedMultilineText = useCallback((value: string) => {
    const normalized = value.replace(/\n/g, '');
    if (normalized.length <= 1) return normalized;
    const midpoint = Math.ceil(normalized.length / 2);
    return `${normalized.slice(0, midpoint)}\n${normalized.slice(midpoint)}`;
  }, []);

  const showReceiveSkeleton = !showAddress && !showPendingBalance && !showConfirmedBalance && Boolean(wallet ?? route.params.address);

  const renderReceiveSkeleton = () => {
    const showTabs = Boolean(wallet && isBIP47Enabled);
    return (
      <View style={[styles.cardPressable, usesNativeMainnetWallet && wide && styles.compactCard]} testID="ReceiveCardSkeleton">
        <View style={[styles.receiveCard, stylesHook.receiveCard, stylesHook.receiveCardColumn]}>
          {showTabs && (
            <View style={styles.tabsInsideCard} onStartShouldSetResponder={() => true}>
              <SegmentedControl
                values={segmentControlValues}
                selectedIndex={segmentControlValues.findIndex(tab => tab === currentTab)}
                onChange={index => setCurrentTab(segmentControlValues[index])}
              />
            </View>
          )}
          <View style={[styles.qrCardWrapper, usesNativeMainnetWallet && styles.qproofQRFrame]}>
            <View style={[usesNativeMainnetWallet ? styles.qproofQR : [styles.qrPlaceholder, stylesHook.qrPlaceholderFill], { width: qrCodeSize, height: qrCodeSize }]} />
          </View>
          {usesNativeMainnetWallet && <View style={styles.receiveAddressSpace} />}
        </View>
      </View>
    );
  };

  const renderReceiveCard = () => {
    const isAddressTab = currentTab === segmentControlValues[0];

    let qrValue: string | undefined;
    let copyText: string | undefined;

    if (isAddressTab) {
      if (!address) return null;
      qrValue = requestURI;
      copyText = isCustom ? requestURI : address;
    } else if (wallet && isBIP47Enabled) {
      qrValue = paymentCodeString || undefined;
      copyText = paymentCodeString || undefined;
    }

    const showTabs = Boolean(wallet && isBIP47Enabled);
    const showTip = !isAddressTab && Boolean(qrValue);
    const showCustomAmount = isAddressTab && isCustom;
    const displayCopyText = copyText && isAddressTab ? toBalancedMultilineText(copyText) : undefined;

    return (
      <Pressable
        onPress={handleCardPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        disabled={!copyText}
        style={[styles.cardPressable, usesNativeMainnetWallet && wide && styles.compactCard]}
        accessibilityRole="button"
        accessibilityLabel={loc.transactions.details_copy}
        testID="ReceiveCard"
      >
        <Animated.View style={[styles.receiveCard, stylesHook.receiveCard, stylesHook.receiveCardColumn, pressAnimatedStyle]}>
          {showTabs && (
            <View
              style={styles.tabsInsideCard}
              // Keep tab interactions local: tapping segmented control should not
              // trigger the parent receive-card copy press.
              onStartShouldSetResponder={() => true}
            >
              <SegmentedControl
                values={segmentControlValues}
                selectedIndex={segmentControlValues.findIndex(tab => tab === currentTab)}
                onChange={index => setCurrentTab(segmentControlValues[index])}
              />
            </View>
          )}

          {showTip && <BlueText style={[styles.paymentCodeDescription, stylesHook.label]}>{loc.receive.bip47_explanation}</BlueText>}

          {showCustomAmount && (
            <View style={styles.customAmountWrapper}>
              {getDisplayAmount() && (
                <BlueText testID="BitcoinAmountText" style={[styles.amount, stylesHook.amount]} numberOfLines={1}>
                  {getDisplayAmount()}
                </BlueText>
              )}
              {customLabel?.length > 0 && (
                <BlueText testID="CustomAmountDescriptionText" style={[styles.label, stylesHook.label]} numberOfLines={1}>
                  {customLabel}
                </BlueText>
              )}
            </View>
          )}

          {qrValue ? (
            <View style={[styles.qrCardWrapper, usesNativeMainnetWallet && styles.qproofQRFrame]}>
              {usesNativeMainnetWallet ? (
                <View style={styles.qproofQR}>
                  <Animated.View key={qrValue} entering={qproofRevealQR}>
                    <QRCode value={qrValue} size={qrCodeSize} qproofTheme />
                  </Animated.View>
                </View>
              ) : (
                <QrStaggerReveal size={qrCodeSize} maskColor="#FFFFFF" runKey={`${currentTab}|${qrValue}`}>
                  <QRCode value={qrValue} size={qrCodeSize} />
                </QrStaggerReveal>
              )}
            </View>
          ) : (
            <View style={styles.bip47NotFoundContainer}>
              <Text style={stylesHook.bip47NotFound}>{loc.bip47.not_found}</Text>
            </View>
          )}

          {copyText && (
            <>
              <View style={[styles.addressRow, usesNativeMainnetWallet && styles.qproofAddressRow]}>
                {usesNativeMainnetWallet && <QProofGlyph name="copy" color={colors.alternativeTextColor} size={17} />}
                <View style={usesNativeMainnetWallet && styles.copyCenter}>
                <CopyTextToClipboard
                  ref={copyRef}
                  text={copyText}
                  displayText={displayCopyText}
                  isAddress={isAddressTab && !usesNativeMainnetWallet}
                  truncated={false}
                  interactive={false}
                  numberOfLines={usesNativeMainnetWallet ? 2 : undefined}
                  ellipsizeMode="middle"
                  style={usesNativeMainnetWallet ? [styles.qproofAddress, { color: colors.foregroundColor }] : undefined}
                />
                </View>
              </View>
            </>
          )}
        </Animated.View>
      </Pressable>
    );
  };

  const hasIncomingCustomParams =
    route.params?.customLabel !== undefined ||
    route.params?.customAmount !== undefined ||
    route.params?.customUnit !== undefined ||
    route.params?.bip21encoded !== undefined ||
    route.params?.isCustom !== undefined;

  useFocusEffect(
    useCallback(() => {
      if (isCustom || hasIncomingCustomParams) return () => {};
      let cancelled = false;
      (async () => {
        try {
          if (wallet) {
            await obtainWalletAddress();
          } else if (!wallet && address) {
            setAddressBIP21Encoded(address);
          }
        } catch (error) {
          if (!cancelled) {
            console.error('Error during focus effect:', error);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [wallet, address, obtainWalletAddress, setAddressBIP21Encoded, isCustom, hasIncomingCustomParams]),
  );

  const showMoreOptionsSheet = useCallback(() => {
    if (!address) return;
    navigate('ReceiveMoreOptions', {
      address,
      currentLabel: customLabel,
      currentAmount: customAmount,
      currentUnit: customUnit,
      preferredUnit: wallet?.getPreferredBalanceUnit() || BitcoinUnit.BTC,
    });
  }, [address, customAmount, customLabel, customUnit, navigate, wallet]);

  useEffect(() => {
    const {
      customLabel: incomingLabel,
      customAmount: incomingAmount,
      customUnit: incomingUnit,
      bip21encoded: incomingBip21,
      isCustom: incomingIsCustom,
    } = route.params;

    const noIncomingParams =
      incomingLabel === undefined &&
      incomingAmount === undefined &&
      incomingUnit === undefined &&
      incomingBip21 === undefined &&
      incomingIsCustom === undefined;

    if (noIncomingParams) return;

    if (incomingIsCustom) {
      setIsCustom(Boolean(incomingAmount || incomingLabel));
      setCustomLabel(incomingLabel ?? '');
      setCustomAmount(incomingAmount ?? '');
      setCustomUnit(incomingUnit ?? BitcoinUnit.BTC);
      if (incomingBip21) {
        setBip21encoded(incomingBip21);
      }
      setShowAddress(true);
      setShowPendingBalance(false);
      setShowConfirmedBalance(false);
    } else {
      const fallbackUnit = wallet?.getPreferredBalanceUnit() || BitcoinUnit.BTC;
      setIsCustom(false);
      setCustomLabel('');
      setCustomAmount('');
      setCustomUnit(fallbackUnit);
      if (incomingBip21) {
        setBip21encoded(incomingBip21);
      }
      setShowAddress(true);
      setShowPendingBalance(false);
      setShowConfirmedBalance(false);
    }

    setParams({ customLabel: undefined, customAmount: undefined, customUnit: undefined, bip21encoded: undefined, isCustom: undefined });
  }, [route.params, setParams, wallet]);

  /**
   * @returns {string} BTC amount, accounting for current `customUnit` and `customUnit`
   */
  const getDisplayAmount = (): string | null => {
    const number = Number(customAmount);
    if (number > 0) {
      switch (customUnit) {
        case BitcoinUnit.BTC:
          return customAmount + ' BTC';
        case BitcoinUnit.SATS:
          return satoshiToBTC(number) + ' BTC';
        case BitcoinUnit.LOCAL_CURRENCY:
          return fiatToBTC(number) + ' BTC';
      }
      return customAmount + ' ' + customUnit;
    } else {
      return null;
    }
  };

  const handleShareButtonPressed = () => {
    const message = currentTab === segmentControlValues[0] ? requestURI : paymentCodeString;

    if (!message) {
      presentAlert({ title: loc.errors.error, message: loc.bip47.not_found });
      return;
    }

    Share.open({ message }).catch(error => console.debug('Error sharing:', error));
  };

  const codeContent = (
    <>
      <Animated.View layout={usesNativeMainnetWallet ? qproofLayout : undefined}>
        {showAddress && renderReceiveCard()}
        {showReceiveSkeleton && renderReceiveSkeleton()}
      </Animated.View>
      {showAddress && currentTab === segmentControlValues[0] && addressLabel ? (
        <AddressLabelBadge
          label={addressLabel}
          style={styles.addressLabelPill}
          onPress={navigateToAddressLabel}
          accessibilityLabel={`${loc.receive.option_label}: ${addressLabel}`}
          testID="ReceiveAddressLabel"
        />
      ) : null}
      {showAddress && address !== undefined && (
        <HandOffComponent title={loc.send.details_address} type={HandOffActivityType.ReceiveOnchain} userInfo={{ address }} />
      )}
      {showConfirmedBalance && renderConfirmedBalance()}
      {showPendingBalance && renderPendingBalance()}
      {!showAddress && !showPendingBalance && !showConfirmedBalance && !showReceiveSkeleton && (
        <View style={styles.loadingContainer}><BlueLoading /></View>
      )}
    </>
  );

  const actions = (
    <>
      {showAddress && currentTab === loc.wallets.details_address && (
        <BlueButtonLink style={styles.link} testID="ReceiveMoreOptionsButton"
          title={loc.receive.details_more_options} onPress={showMoreOptionsSheet} />
      )}
      <Button onPress={handleShareButtonPressed} title={loc.receive.details_share}
        disabled={!bip21encoded && !(currentTab === segmentControlValues[1] && isBIP47Enabled)} />
    </>
  );

  if (usesNativeMainnetWallet) {
    return (
      <View style={[styles.flex, stylesHook.root]}
        onLayout={({ nativeEvent }) => setMeasuredHeight(nativeEvent.layout.height)}>
        <QProofBackdrop receiveSize={qrCodeSize} wide={wide} glowColor={walletGlow} headerHeight={headerHeight} />
        <View style={[styles.fixedPage, wide && styles.widePage, { paddingTop: headerHeight, paddingBottom: Math.max(12, insets.bottom) }]}>
          <View style={[styles.codeGroup, wide && styles.wideCodeGroup]}>{codeContent}</View>
          <View style={[styles.fixedActions, wide && styles.wideActions]}>{actions}</View>
        </View>
      </View>
    );
  }

  return (
    <Animated.View layout={Layout.duration(200)} style={[styles.flex, stylesHook.root]}>
      <SafeAreaScrollView centerContent automaticallyAdjustKeyboardInsets testID="ReceiveDetailsScrollView"
        style={stylesHook.root} contentContainerStyle={styles.root} keyboardShouldPersistTaps="always">
        {codeContent}
        <View style={styles.share}><BlueCard>{actions}</BlueCard></View>
      </SafeAreaScrollView>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  fixedPage: { flex: 1, alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20 },
  widePage: { flexDirection: 'row', justifyContent: 'center', gap: 20 },
  codeGroup: { flex: 1, width: '100%', minHeight: 0 },
  wideCodeGroup: { width: '54%', justifyContent: 'center' },
  fixedActions: { width: '100%', maxWidth: 420, paddingBottom: 8 },
  wideActions: { flex: 1, width: 'auto', alignSelf: 'center' },
  compactCard: { marginTop: 6, marginBottom: 0 },
  qproofQRFrame: { backgroundColor: 'transparent', borderRadius: QR_FRAME_RADIUS },
  qproofQR: { borderRadius: QR_SURFACE_RADIUS, overflow: 'hidden', backgroundColor: QPROOF_QR_BACKGROUND },
  root: {
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  flex: {
    flex: 1,
  },
  scrollBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  share: {
    width: '100%',
    paddingHorizontal: 32,
    marginBottom: 16,
  },
  link: {
    marginVertical: 16,
    paddingHorizontal: 32,
  },
  amount: {
    fontWeight: '600',
    fontSize: 36,
    textAlign: 'center',
  },
  label: {
    fontWeight: '600',
    textAlign: 'center',
    paddingBottom: 12,
  },
  cardPressable: {
    alignSelf: 'center',
    marginHorizontal: CARD_HORIZONTAL_MARGIN,
    marginTop: usesNativeMainnetWallet ? 32 : 56,
    marginBottom: 8,
  },
  receiveCard: {
    borderRadius: RECEIVE_CARD_RADIUS,
    paddingHorizontal: CARD_INTERNAL_PADDING,
    paddingTop: CARD_INTERNAL_PADDING,
    paddingBottom: usesNativeMainnetWallet ? 8 : 16,
    alignItems: 'center',
  },
  tabsInsideCard: {
    width: '100%',
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 8,
  },
  paymentCodeDescription: {
    alignSelf: 'stretch',
    textAlign: 'left',
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 8,
  },
  customAmountWrapper: {
    width: '100%',
    paddingHorizontal: 8,
    paddingTop: 8,
  },
  qrCardWrapper: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: QR_CARD_PADDING,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 4,
  },
  qrPlaceholder: {
    borderRadius: 4,
  },
  qproofAddress: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 14, textAlign: 'center', lineHeight: 20 },
  qproofAddressRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, marginTop: 8, gap: 7 },
  copyCenter: { flexShrink: 1, minWidth: 0 },
  receiveAddressSpace: { height: 56 },
  addressRow: {
    alignSelf: 'stretch',
    marginHorizontal: -CARD_INTERNAL_PADDING,
    paddingHorizontal: usesNativeMainnetWallet ? 32 : 16,
    minHeight: 48,
    marginTop: 24,
    justifyContent: 'center',
  },
  addressLabelPill: {
    alignSelf: 'center',
    maxWidth: '86%',
    paddingHorizontal: 14,
    paddingVertical: 7,
    marginTop: 8,
  },
  bip47NotFoundContainer: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
  },
});

export default ReceiveDetails;
