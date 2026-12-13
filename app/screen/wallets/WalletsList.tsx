import React, { useCallback, useContext, useEffect, useReducer, useRef, useMemo } from 'react';
import { useNavigation, useFocusEffect, useIsFocused } from '@react-navigation/native';
import { Alert, Animated, findNodeHandle, Image, InteractionManager, Platform, RefreshControl, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { getClipboardContent } from '../../blue_modules/clipboard';
import { isDesktop, isIOS26OrHigher } from '../../blue_modules/environment';
import * as fs from '../../blue_modules/fs';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../../blue_modules/hapticFeedback';
import DeeplinkSchemaMatch from '../../class/deeplink-schema-match';
import { ExtendedTransaction, Transaction, TWallet } from '../../class/wallets/types';
import presentAlert from '../../components/Alert';
import { FButton, FContainer, FloatButtonsBottomFade, getFloatingButtonReservedHeight } from '../../components/FloatButtons';
import { useTheme } from '../../components/themes';
import { TransactionListItem } from '../../components/TransactionListItem';
import { TX_ROW_BASE_HEIGHT } from '../../components/ListItem';
import WalletsCarousel, {
  getWalletCarouselItemWidth,
  CarouselListRefType,
  getWalletCarouselHeight,
} from '../../components/WalletsCarousel';
import { useSizeClass, SizeClass } from '../../blue_modules/sizeClass';
import loc, { formatBalanceWithoutSuffix } from '../../loc';
import ActionSheet from '../ActionSheet';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { ConnectionPollContext } from '../../navigation/ConnectionPollContext';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';
import { useStorage } from '../../hooks/context/useStorage';
import TotalWalletsBalance from '../../components/TotalWalletsBalance';
import { useSettings } from '../../hooks/context/useSettings';
import useScreenMenuActions from '../../hooks/useScreenMenuActions';
import SafeAreaSectionList from '../../components/SafeAreaSectionList';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scanQrHelper } from '../../helpers/scan-qr';
import { BitcoinUnit, Chain } from '../../models/bitcoinUnits';
import * as BlueElectrum from '../../blue_modules/BlueElectrum';
import QProofGlyph from '../../components/icons/QProofGlyph';
import QProofMainPage from './QProofMainPage';
import { newestFirst } from '../../blue_modules/qproof/tx-order';
import { QProofBlurredWalletHeader, QProofScrollFade } from '../../components/QProofScrollFade';
import { getWalletColor } from '../../components/qproofWalletColor';
import { qproofStyle } from '../../components/qproofStyle';
import { usesNativeMainnetWallet } from '../../blue_modules/qproof/mainnet-build';
import QProofGlassPanel from './QProofGlassPanel';
import QProofBrand from '../../components/icons/QProofBrand';
import QProofPressable from './QProofPressable';
import QProofWelcome from './QProofWelcome';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { autoProveIncoming } from '../../blue_modules/qproof/mainnet-proof';

const WalletsListSections = { CAROUSEL: 'CAROUSEL', TRANSACTIONS: 'TRANSACTIONS' };
const SECTION_HEADER_BASE_HEIGHT = 56;

/** Electrum `ping` while the list is visible; detects mid-session drops without polling when user is elsewhere. */
const ELECTRUM_HEALTH_POLL_WHILE_WALLETS_LIST_FOCUSED_MS = 30_000;

type SectionData = {
  key: string;
  data: Transaction[] | string[];
};

enum ActionTypes {
  SET_LOADING,
  SET_WALLETS,
  SET_CURRENT_INDEX,
  SET_REFRESH_FUNCTION,
}

interface SetLoadingAction {
  type: ActionTypes.SET_LOADING;
  payload: boolean;
}

interface SetWalletsAction {
  type: ActionTypes.SET_WALLETS;
  payload: TWallet[];
}

interface SetCurrentIndexAction {
  type: ActionTypes.SET_CURRENT_INDEX;
  payload: number;
}

interface SetRefreshFunctionAction {
  type: ActionTypes.SET_REFRESH_FUNCTION;
  payload: () => void;
}

type WalletListAction = SetLoadingAction | SetWalletsAction | SetCurrentIndexAction | SetRefreshFunctionAction;

interface WalletListState {
  isLoading: boolean;
  wallets: TWallet[];
  currentWalletIndex: number;
  refreshFunction: () => void;
}

const initialState = {
  isLoading: false,
  wallets: [],
  currentWalletIndex: 0,
  refreshFunction: () => {},
};

function reducer(state: WalletListState, action: WalletListAction) {
  switch (action.type) {
    case ActionTypes.SET_LOADING:
      return { ...state, isLoading: action.payload };
    case ActionTypes.SET_WALLETS:
      return { ...state, wallets: action.payload };
    case ActionTypes.SET_CURRENT_INDEX:
      return { ...state, currentWalletIndex: action.payload };
    case ActionTypes.SET_REFRESH_FUNCTION:
      return { ...state, refreshFunction: action.payload };
    default:
      return state;
  }
}

type NavigationProps = NativeStackNavigationProp<DetailViewStackParamList, 'WalletsList'>;

const WalletsList: React.FC = () => {
  const [state, dispatch] = useReducer(reducer, initialState);
  const { isLoading } = state;
  const { sizeClass, isLarge } = useSizeClass();
  const walletsCarousel = useRef<CarouselListRefType>(null);
  const connectionPoll = useContext(ConnectionPollContext);
  const currentWalletIndex = useRef<number>(0);
  const { wallets, getTransactions, refreshAllWalletTransactions } = useStorage();
  const { isTotalBalanceEnabled, isElectrumDisabled } = useSettings();
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const verticalScroll = useRef(new Animated.Value(0)).current;
  const headerOpacity = verticalScroll.interpolate({ inputRange: [0, 26, 60], outputRange: [1, 0.46, 0], extrapolate: 'clamp' });
  const blurredHeaderOpacity = verticalScroll.interpolate({ inputRange: [0, 26, 60], outputRange: [0, 0.42, 0], extrapolate: 'clamp' });
  const carouselHeight = getWalletCarouselHeight(fontScale);
  const transactionItemHeight = Math.round(TX_ROW_BASE_HEIGHT * fontScale);
  const sectionHeaderHeight = Math.round(SECTION_HEADER_BASE_HEIGHT * fontScale);
  const floatingButtonHeight = getFloatingButtonReservedHeight(fontScale, insets.bottom);
  const { colors, scanImage } = useTheme();
  const navigation = useNavigation<NavigationProps>();
  const isFocused = useIsFocused();
  const dataSource = getTransactions(undefined, 10);
  const [selectedMainnet, setSelectedMainnet] = React.useState<string>();
  const [mainnetConnected, setMainnetConnected] = React.useState(BlueElectrum.isConnected);
  useEffect(() => BlueElectrum.subscribeConnectionState(() => setMainnetConnected(BlueElectrum.isConnected())), []);
  const mainnetWallets = wallets.filter(wallet => wallet.chain === Chain.ONCHAIN);
  const isMainnetHome = usesNativeMainnetWallet && !isDesktop && !isLarge && (mainnetWallets.length > 0 || !wallets.length);
  // The home shows the activity of the wallet whose card is in focus, not a mix of every wallet.
  const focusedMainnetWallet = mainnetWallets.find(wallet => wallet.getID() === selectedMainnet) ?? mainnetWallets[0];
  const focusedWalletIndex = focusedMainnetWallet ? wallets.indexOf(focusedMainnetWallet) : -1;
  const focusedColor = focusedMainnetWallet ? getWalletColor(focusedMainnetWallet.qproofWalletColor, mainnetWallets.indexOf(focusedMainnetWallet)) : undefined;
  const focusedTransactions = focusedWalletIndex >= 0
    ? getTransactions(focusedWalletIndex).sort(newestFirst).slice(0, 10)
    : [];
  // A Q-proofed wallet gets receipts for new incoming bitcoin without the user asking.
  // Runs again when a transaction arrives and when one confirms (receipts wait for the first confirmation).
  const focusedTxs = focusedMainnetWallet?.getTransactions() ?? [];
  const focusedTxCount = focusedTxs.length;
  const focusedConfirmedCount = focusedTxs.filter(tx => (tx.confirmations ?? 0) > 0).length;
  useEffect(() => {
    if (focusedMainnetWallet instanceof HDSegwitBech32Wallet) void autoProveIncoming(focusedMainnetWallet).catch(() => {});
  }, [focusedMainnetWallet, focusedTxCount, focusedConfirmedCount]);
  const walletsCount = useRef<number>(wallets.length);
  const walletActionButtonsRef = useRef<View>(null);

  const stylesHook = StyleSheet.create({
    walletsListWrapper: {
      backgroundColor: colors.brandingColor,
    },
    listHeaderBack: {
      backgroundColor: colors.background,
      paddingTop: sizeClass === SizeClass.Large ? 8 : 0,
      minHeight: sectionHeaderHeight,
    },
    listHeaderText: {
      color: colors.foregroundColor,
      marginVertical: Math.round(16 * fontScale),
    },
  });

  const refreshWallets = useCallback(
    async (index: number | undefined, showLoadingIndicator = true, showUpdateStatusIndicator = false) => {
      if (isElectrumDisabled) return;
      dispatch({ type: ActionTypes.SET_LOADING, payload: showLoadingIndicator });
      try {
        await refreshAllWalletTransactions(index, showUpdateStatusIndicator);
      } catch (error) {
        console.error(error);
      } finally {
        dispatch({ type: ActionTypes.SET_LOADING, payload: false });
        // After a native Electrum error alert, the first `refreshing={false}` can fail to repaint until the
        // alert is dismissed; run again once interactions finish so pull-to-refresh does not appear stuck.
        InteractionManager.runAfterInteractions(() => {
          dispatch({ type: ActionTypes.SET_LOADING, payload: false });
        });
      }
    },
    [isElectrumDisabled, refreshAllWalletTransactions],
  );

  const refreshTransactions = useCallback(() => {
    // Manual pull-to-refresh already has its own loading UI, so we
    // don't surface the global "Updating..." header pill here.
    return refreshWallets(undefined, true, false);
  }, [refreshWallets]);

  useEffect(() => {
    // Initial load of transactions without triggering scroll
    const initialLoad = async () => {
      if (isElectrumDisabled) return;
      try {
        await refreshAllWalletTransactions(undefined, true);
      } catch (error) {
        console.error(error);
      }
    };

    initialLoad();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onRefresh = useCallback(() => {
    console.debug('WalletsList onRefresh');
    return refreshTransactions();
    // Optimized for Mac option doesn't like RN Refresh component. Menu Elements now handles it for macOS
  }, [refreshTransactions]);

  useScreenMenuActions({ reloadTransactions: !isElectrumDisabled && !isLoading ? onRefresh : undefined });

  useFocusEffect(
    useCallback(() => {
      connectionPoll?.pollConnection();
    }, [connectionPoll]),
  );

  useEffect(() => {
    if (!isFocused || isElectrumDisabled || !connectionPoll) return;
    const interval = setInterval(() => {
      connectionPoll.pollConnection();
    }, ELECTRUM_HEALTH_POLL_WHILE_WALLETS_LIST_FOCUSED_MS);
    return () => clearInterval(interval);
  }, [isFocused, isElectrumDisabled, connectionPoll]);

  useEffect(() => {
    // new wallet added - no longer auto-scrolls
    if (!isLarge) {
      // Just update the count, no scrolling
      walletsCount.current = wallets.length;
    }
  }, [isLarge, wallets]);

  const onBarScanned = useCallback(
    (value: any) => {
      if (!value) return;
      try {
        DeeplinkSchemaMatch.navigationRouteFor({ url: value }, completionValue => {
          triggerHapticFeedback(HapticFeedbackTypes.NotificationSuccess);
          // @ts-ignore: for now
          navigation.navigate(...completionValue);
        });
      } catch (e: any) {
        Alert.alert(loc.send.details_scan_error, e.message);
      }
    },
    [navigation],
  );

  const handleClick = useCallback(
    (item?: TWallet) => {
      if (item?.getID) {
        const walletID = item.getID();
        navigation.navigate('WalletTransactions', {
          walletID,
          walletType: item.type,
        });
      } else {
        navigation.navigate('AddWalletRoot');
      }
    },
    [navigation],
  );

  const onSnapToItem = useCallback(
    (e: { nativeEvent: { contentOffset: any } }) => {
      if (!isFocused) return;

      const contentOffset = e.nativeEvent.contentOffset;
      const cardWidth = getWalletCarouselItemWidth(width);
      const snapStep = cardWidth; // keep in sync with WalletsCarousel snap interval
      const index = Math.max(0, Math.round(contentOffset.x / snapStep));

      if (currentWalletIndex.current !== index) {
        console.debug('onSnapToItem', wallets.length === index ? 'NewWallet/Importing card' : index);
        triggerHapticFeedback(HapticFeedbackTypes.Selection);
        if (wallets[index] && (wallets[index].timeToRefreshBalance() || wallets[index].timeToRefreshTransaction())) {
          refreshWallets(index, false, false);
        }
        currentWalletIndex.current = index;
      }
    },
    [isFocused, refreshWallets, wallets, width],
  );

  const renderListHeaderComponent = useCallback(() => {
    return (
      <View style={[styles.listHeaderBack, stylesHook.listHeaderBack]}>
        <Text
          textBreakStrategy="simple"
          style={[styles.listHeaderText, stylesHook.listHeaderText]}
          numberOfLines={2}
          adjustsFontSizeToFit={true}
        >
          {`${loc.transactions.list_title}${'  '}`}
        </Text>
      </View>
    );
  }, [stylesHook.listHeaderBack, stylesHook.listHeaderText]);

  const handleLongPress = useCallback(() => {
    navigation.navigate('ManageWallets');
  }, [navigation]);

  const renderTransactionListsRow = useCallback(
    (item: ExtendedTransaction) => (
      // Ark wallet rows have no on-chain `hash` — fall back to their
      // synthetic `txid` so each row gets a unique React key.
      <TransactionListItem
        key={item.hash ?? (item as { txid?: string }).txid}
        item={item}
        itemPriceUnit={item.walletPreferredBalanceUnit}
        walletID={item.walletID}
      />
    ),
    [],
  );

  const renderWalletsCarousel = useCallback(() => {
    return (
      <>
        <WalletsCarousel
          data={wallets}
          extraData={[wallets]}
          onPress={handleClick}
          handleLongPress={handleLongPress}
          onMomentumScrollEnd={onSnapToItem}
          ref={walletsCarousel}
          onNewWalletPress={handleClick}
          testID="WalletsList"
          horizontal
          scrollEnabled={isFocused}
          animateChanges={true}
        />
      </>
    );
  }, [handleClick, handleLongPress, isFocused, onSnapToItem, wallets]);

  const renderSectionItem = useCallback(
    (item: { section: any; item: ExtendedTransaction }) => {
      switch (item.section.key) {
        case WalletsListSections.CAROUSEL:
          return sizeClass === SizeClass.Large ? null : renderWalletsCarousel();
        case WalletsListSections.TRANSACTIONS:
          return renderTransactionListsRow(item.item);
        default:
          return null;
      }
    },
    [sizeClass, renderTransactionListsRow, renderWalletsCarousel],
  );

  const renderSectionHeader = useCallback(
    (section: { section: { key: any } }) => {
      if (sizeClass === SizeClass.Large) {
        return null;
      }

      switch (section.section.key) {
        case WalletsListSections.TRANSACTIONS:
          return renderListHeaderComponent();
        case WalletsListSections.CAROUSEL: {
          const shouldShowTotalBalance = isTotalBalanceEnabled && wallets.length > 1;
          return shouldShowTotalBalance ? (
            <View style={stylesHook.walletsListWrapper}>
              <TotalWalletsBalance />
            </View>
          ) : (
            <View style={[styles.listHeaderBack, stylesHook.listHeaderBack]}>
              <Text
                textBreakStrategy="simple"
                style={[styles.listHeaderText, stylesHook.listHeaderText]}
                numberOfLines={2}
                adjustsFontSizeToFit={true}
              >
                {`${loc.wallets.wallets}${'  '}`}
              </Text>
            </View>
          );
        }
        default:
          return null;
      }
    },
    [
      sizeClass,
      isTotalBalanceEnabled,
      renderListHeaderComponent,
      stylesHook.listHeaderBack,
      stylesHook.listHeaderText,
      stylesHook.walletsListWrapper,
      wallets.length,
    ],
  );

  const renderSectionFooter = useCallback(
    (section: { section: { key: any } }) => {
      switch (section.section.key) {
        case WalletsListSections.TRANSACTIONS:
          if (dataSource.length === 0 && !isLoading) {
            return (
              <View style={styles.footerRoot} testID="NoTransactionsMessage">
                <Text style={styles.footerEmpty}>{loc.wallets.list_empty_txs1}</Text>
                <Text style={styles.footerStart}>{loc.wallets.list_empty_txs2}</Text>
              </View>
            );
          } else {
            return null;
          }
        default:
          return null;
      }
    },
    [dataSource.length, isLoading],
  );

  const onScanButtonPressed = useCallback(() => {
    scanQrHelper().then(onBarScanned);
  }, [onBarScanned]);

  const pasteFromClipboard = useCallback(async () => {
    onBarScanned(await getClipboardContent());
  }, [onBarScanned]);

  const sendButtonLongPress = useCallback(async () => {
    const isClipboardEmpty = (await getClipboardContent())?.trim().length === 0;

    const options = [loc._.cancel, loc.wallets.list_long_choose, loc.wallets.list_long_scan];
    if (!isClipboardEmpty) {
      options.push(loc.wallets.paste_from_clipboard);
    }

    const anchor = findNodeHandle(walletActionButtonsRef.current);
    if (anchor === null) return;
    const props = { title: loc.send.header, options, cancelButtonIndex: 0, anchor };

    ActionSheet.showActionSheetWithOptions(props, buttonIndex => {
      switch (buttonIndex) {
        case 0:
          break;
        case 1:
          fs.showImagePickerAndReadImage()
            .then(onBarScanned)
            .catch(error => {
              triggerHapticFeedback(HapticFeedbackTypes.NotificationError);
              presentAlert({ title: loc.errors.error, message: error.message });
            });
          break;
        case 2:
          scanQrHelper().then(onBarScanned);
          break;
        case 3:
          if (!isClipboardEmpty) {
            pasteFromClipboard();
          }
          break;
      }
    });
  }, [onBarScanned, pasteFromClipboard]);

  const renderScanButton = useCallback(() => {
    if (wallets.length > 0) {
      return (
        <>
          <FloatButtonsBottomFade />
          <FContainer ref={walletActionButtonsRef}>
            <FButton
              onPress={onScanButtonPressed}
              onLongPress={sendButtonLongPress}
              icon={<Image resizeMode="stretch" source={scanImage} />}
              text={loc.send.details_scan}
              testID="HomeScreenScanButton"
            />
          </FContainer>
        </>
      );
    } else {
      return null;
    }
  }, [onScanButtonPressed, scanImage, sendButtonLongPress, wallets.length]);

  const sectionListKeyExtractor = useCallback((item: any, index: any) => {
    if (typeof item === 'string') return item;
    const txKey = item?.hash || item?.txid;
    if (txKey && item?.walletID) return `${txKey}_${item.walletID}`;
    return txKey || `${item}${index}`;
  }, []);

  const refreshProps = isDesktop || isElectrumDisabled ? {} : { refreshing: isLoading, onRefresh };

  const sections: SectionData[] = useMemo(() => {
    // On large screens, only show transactions section
    if (sizeClass === SizeClass.Large) {
      return [{ key: WalletsListSections.TRANSACTIONS, data: dataSource }];
    }

    // On smaller screens, show both carousel and transactions
    return [
      { key: WalletsListSections.CAROUSEL, data: [WalletsListSections.CAROUSEL] },
      { key: WalletsListSections.TRANSACTIONS, data: dataSource },
    ];
  }, [sizeClass, dataSource]);

  // Constants for layout calculations
  const getSectionHeaderHeight = useCallback(() => {
    return sectionHeaderHeight + (sizeClass === SizeClass.Large ? Math.round(20 * fontScale) : 0);
  }, [sizeClass, sectionHeaderHeight, fontScale]);

  const getItemLayout = useCallback(
    (data: any, index: number) => {
      const headerHeight = getSectionHeaderHeight();

      if (sizeClass === SizeClass.Large) {
        // On large screens: only transaction items, no carousel
        return {
          length: transactionItemHeight,
          offset: transactionItemHeight * index,
          index,
        };
      } else {
        // On smaller screens: first item is carousel, rest are transactions
        // First section: Carousel
        if (index === 0) {
          return {
            length: carouselHeight,
            offset: 0,
            index,
          };
        }

        // Second section: Transactions
        // Need to account for:
        // 1. Carousel height
        // 2. Section header height for transactions section
        // 3. Transaction items
        const transactionIndex = index - 1; // Adjust index to account for carousel
        return {
          length: transactionItemHeight,
          offset: carouselHeight + headerHeight + transactionItemHeight * transactionIndex,
          index,
        };
      }
    },
    [sizeClass, getSectionHeaderHeight, carouselHeight, transactionItemHeight],
  );

  if (isMainnetHome && wallets.length === 0) {
    return (
      <QProofWelcome
        onCreate={() => navigation.navigate('AddWalletRoot')}
        // @ts-expect-error AddWalletRoot is a nested stack; its param list is not typed on this route
        onImport={() => navigation.navigate('AddWalletRoot', { screen: 'ImportWallet' })}
      />
    );
  }

  if (isMainnetHome) {
    const connected = !isElectrumDisabled && mainnetConnected;
    return (
      <View style={mainnetStyle.screen}>
        <StatusBar barStyle="light-content" />
        <QProofScrollFade height={insets.top + 17}>
        <Animated.ScrollView
          style={mainnetStyle.scroll}
          contentContainerStyle={[mainnetStyle.content, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}
          contentInsetAdjustmentBehavior="never"
          scrollEventThrottle={16}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: verticalScroll } } }], { useNativeDriver: true })}
          refreshControl={
            !isElectrumDisabled ? <RefreshControl progressViewOffset={insets.top} refreshing={isLoading} onRefresh={onRefresh} tintColor="#a7ff58" colors={['#a7ff58']} progressBackgroundColor="#16200f" /> : undefined
          }
        >
          <View style={mainnetStyle.header}>
            <Animated.View style={[mainnetStyle.headerControls, { opacity: headerOpacity }]}>
            <Text style={mainnetStyle.title}>{loc.wallets.list_title}</Text>
            <QProofPressable accessibilityRole="button" accessibilityLabel="Add wallet" style={mainnetStyle.headerButton}
              onPress={() => handleClick()}>
              <View style={mainnetStyle.headerGlass}><QProofGlyph name="add" color="#f3f8ed" size={22} /></View>
            </QProofPressable>
            <QProofPressable accessibilityRole="button" accessibilityLabel="Settings" style={mainnetStyle.headerButton}
              onPress={() => navigation.navigate('Settings')}>
              <View style={mainnetStyle.headerGlass}><QProofGlyph name="more" color="#f3f8ed" size={23} /></View>
            </QProofPressable>
            </Animated.View>
            <QProofBlurredWalletHeader width={width - 40} label={loc.wallets.list_title} opacity={blurredHeaderOpacity} />
          </View>
          <QProofMainPage
            network="mainnet"
            wallets={mainnetWallets.map((wallet, index) => ({
              id: wallet.getID(),
              label: wallet.getLabel(),
              balance: wallet.hideBalance ? '••••' : String(formatBalanceWithoutSuffix(wallet.getBalance(), BitcoinUnit.BTC)),
              connected,
              canReceive: wallet.allowReceive(),
              canSend: wallet.allowSend(),
              color: getWalletColor(wallet.qproofWalletColor, index),
            }))}
            selectedId={selectedMainnet}
            onSelect={setSelectedMainnet}
            onOpen={walletID => navigation.navigate('WalletDetails', { walletID })}
            onReceive={walletID => navigation.navigate('ReceiveDetails', { walletID })}
            onSend={walletID => navigation.navigate('SendDetailsRoot', { screen: 'SendDetails', params: { walletID } })}
            onAdd={() => handleClick()}
            renderBrand={() => (
              <View style={mainnetStyle.brand} accessibilityLabel="Q-Proof brand">
                <QProofBrand width={84} />
              </View>
            )}
            transactions={
              <QProofGlassPanel dark style={[mainnetStyle.activity, focusedColor && {
                backgroundColor: focusedColor.surface + '99', borderColor: focusedColor.accent + '2e', shadowColor: focusedColor.glow }]}>
                {focusedTransactions.length
                  ? focusedTransactions.map(renderTransactionListsRow)
                  : <Text style={mainnetStyle.empty}>Wallet activity will appear here.</Text>}
              </QProofGlassPanel>
            }
          />
        </Animated.ScrollView>
        </QProofScrollFade>
      </View>
    );
  }

  return (
    <>
      <SafeAreaSectionList<any | string, SectionData>
        testID="Wallets"
        renderItem={renderSectionItem}
        keyExtractor={sectionListKeyExtractor}
        renderSectionHeader={renderSectionHeader}
        initialNumToRender={10}
        renderSectionFooter={renderSectionFooter}
        sections={sections}
        extraData={wallets}
        floatingButtonHeight={floatingButtonHeight}
        maxToRenderPerBatch={10}
        updateCellsBatchingPeriod={50}
        getItemLayout={getItemLayout}
        ignoreTopInset={true} // Ignore top inset as the screen header already handles it
        // On iOS 26+, let the section headers scroll naturally with the content rather than sticking
        stickySectionHeadersEnabled={!isIOS26OrHigher}
        {...refreshProps}
      />
      {renderScanButton()}
    </>
  );
};

const mainnetStyle = StyleSheet.create({
  screen: { flex: 1, backgroundColor: qproofStyle.surface.qrBlack },
  header: { paddingBottom: 10 },
  headerControls: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, color: '#f3f8ed', fontSize: 22, fontWeight: '600', letterSpacing: -0.5 },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerGlass: { width: 37, height: 37, borderRadius: 19, backgroundColor: '#25362b', borderColor: '#4d624f', borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  scroll: { backgroundColor: 'transparent' },
  content: { paddingHorizontal: 20 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  activity: { backgroundColor: '#141d16', borderWidth: StyleSheet.hairlineWidth, borderColor: '#26372a', shadowOpacity: 0.22, shadowRadius: 28, shadowOffset: { width: 0, height: 0 } },
  empty: { padding: 22, color: '#a1aca3', fontSize: 15 },
});

export default WalletsList;

const styles = StyleSheet.create({
  listHeaderBack: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    minHeight: 56,
  },
  listHeaderText: {
    fontWeight: 'bold',
    fontSize: 24,
    marginVertical: 16,
    flexWrap: 'wrap',
    flexShrink: 1,
  },
  footerRoot: {
    top: 80,
    height: 160,
    marginBottom: 80,
  },
  footerEmpty: {
    fontSize: 18,
    color: '#9aa0aa',
    textAlign: 'center',
  },
  footerStart: {
    fontSize: 18,
    color: '#9aa0aa',
    textAlign: 'center',
    fontWeight: '600',
  },
});
