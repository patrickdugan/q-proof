import Clipboard from '@react-native-clipboard/clipboard';
import BigNumber from 'bignumber.js';
import dayjs from 'dayjs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  TextInputSelectionChangeEvent,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  Keyframe,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import {
  CurrencyRate,
  fiatToBTC,
  getCurrencySymbol,
  isRateOutdated,
  mostRecentFetchedRate,
  satoshiToBTC,
  updateExchangeRate,
} from '../blue_modules/currency';
import triggerHapticFeedback, { HapticFeedbackTypes } from '../blue_modules/hapticFeedback';
import confirm from '../helpers/confirm';
import loc, { formatBalancePlain, formatBalanceWithoutSuffix, removeTrailingZeros } from '../loc';
import { BitcoinUnit } from '../models/bitcoinUnits';
import Badge from './Badge';
import BlueText from './BlueText';
import Icon from './Icon';
import { useTheme } from './themes';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';

export const conversionCache: { [key: string]: string } = {};

export const getCachedSatoshis = (amount: string): string | undefined => {
  return conversionCache[amount + BitcoinUnit.LOCAL_CURRENCY];
};

export const setCachedSatoshis = (amount: string, sats: string): void => {
  conversionCache[amount + BitcoinUnit.LOCAL_CURRENCY] = sats;
};

const INPUT_HORIZONTAL_PADDING = 6;
const INPUT_VERTICAL_PADDING = 2;
const MAX_INPUT_WIDTH = 320;
const CRYPTO_CONTAINER_OFFSET = -12;
const SWAP_ICON_SIZE = 24;
const CHAR_FADE_IN_DURATION_MS = 240;
const CHAR_FADE_OUT_DURATION_MS = 160;
const CHAR_LAYOUT_DURATION_MS = 180;
const SIZER_LAYOUT_DURATION_MS = 200;

const androidFontPaddingStyle = Platform.OS === 'android' ? { includeFontPadding: false } : null;

const sizerLayoutTransition = LinearTransition.duration(SIZER_LAYOUT_DURATION_MS).easing(Easing.out(Easing.quad));
const charLayoutTransition = LinearTransition.duration(CHAR_LAYOUT_DURATION_MS).easing(Easing.out(Easing.quad));
const charEntering = FadeIn.duration(CHAR_FADE_IN_DURATION_MS);
const charExiting = FadeOut.duration(CHAR_FADE_OUT_DURATION_MS);

// Q-Proof: each digit rises into place with a small overshoot, and leaves by sinking and shrinking.
const qproofCharEntering = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 22 }, { scale: 0.5 }] },
  55: { opacity: 1, transform: [{ translateY: -4 }, { scale: 1.1 }], easing: Easing.out(Easing.cubic) },
  100: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }], easing: Easing.inOut(Easing.quad) },
}).duration(340).delay(50);
const qproofCharExiting = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
  100: { opacity: 0, transform: [{ translateY: -10 }, { scale: 0.7 }], easing: Easing.out(Easing.quad) },
}).duration(120);
const qproofLayoutTransition = LinearTransition.springify().damping(18).stiffness(220).mass(0.7);
const QPROOF_DEFAULT_ACCENT = '#c9ff8f';
const QPROOF_DEFAULT_GLOW = '#8fff53';

type AmountInputProps = Omit<TextInputProps, 'onChangeText' | 'value'> & {
  /**
   * Whether the input is in a loading state
   */
  isLoading?: boolean;
  /**
   * Whether the input is disabled
   */
  disabled?: boolean;
  /**
   * The current amount value as a string in the current unit denomination
   * e.g. '0.001' or '9.43' or '10000'
   */
  amount?: string;
  /**
   * The current unit of the amount (BTC, SATS, LOCAL_CURRENCY)
   */
  unit: BitcoinUnit;
  /**
   * Callback that returns currently typed amount in current denomination
   * e.g. 0.001 or 10000 or $9.34 (btc, sat, fiat)
   */
  onChangeText: (text: string) => void;
  /**
   * Callback that's fired to notify of currently selected denomination
   * Returns a BitcoinUnit value
   */
  onAmountUnitChange: (unit: BitcoinUnit) => void;
  /**
   * Q-Proof only: colour of the number and of the light behind it (the wallet's colours).
   */
  accentColor?: string;
  glowColor?: string;
  /**
   * Estimated sendable amount in satoshis when MAX is selected.
   * Displayed below the MAX label. Pass null to hide.
   */
  maxSendableAmount?: number | null;
  /**
   * When true, shows ≈ prefix for maxSendableAmount (indicates estimate).
   */
  isMaxAmountEstimate?: boolean;
};

export const AmountInput: React.FC<AmountInputProps> = props => {
  const textInputRef = useRef<TextInput>(null);
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const amount = props.amount || '0'; // internally amount is aways a string with a correct number
  const {
    onChangeText,
    unit,
    onAmountUnitChange,
    disabled = false,
    isLoading = false,
    maxSendableAmount,
    isMaxAmountEstimate,
    style: styleOverride,
    accentColor = QPROOF_DEFAULT_ACCENT,
    glowColor = QPROOF_DEFAULT_GLOW,
    ...otherProps
  } = props;
  const [isRateBeingUpdatedLocal, setIsRateBeingUpdatedLocal] = useState(false);
  const [outdatedRefreshRate, setOutdatedRefreshRate] = useState<CurrencyRate | undefined>();

  const maxLength = useMemo(() => {
    switch (unit) {
      case BitcoinUnit.BTC:
        return 11;
      case BitcoinUnit.SATS:
        return 15;
      default:
        return 15;
    }
  }, [unit]);

  const displayAmount = useMemo(() => {
    if (amount === BitcoinUnit.MAX) {
      return loc.units.MAX;
    }

    return parseFloat(amount) >= 0 ? String(amount) : undefined;
  }, [amount]);

  const measureAmountText = displayAmount && displayAmount.length > 0 ? displayAmount : '0';
  const inputFontSize = usesNativeMainnetWallet
    ? Math.max(30, Math.min(72, Math.floor((Math.min(windowWidth, 560) - 120) / (Math.max(1, measureAmountText.length) * 0.62))))
    : amount.length > 10 ? 20 : 36;

  const inputTextAlign = useMemo((): 'left' | 'right' | 'center' => {
    if (amount === BitcoinUnit.MAX) return 'center';
    return unit === BitcoinUnit.LOCAL_CURRENCY ? 'left' : 'right';
  }, [amount, unit]);

  const secondaryDisplayCurrency = useMemo(() => {
    if (amount === BitcoinUnit.MAX) {
      return '';
    }
    switch (unit) {
      case BitcoinUnit.BTC: {
        const sat = new BigNumber(amount).multipliedBy(100000000).toNumber();
        return formatBalanceWithoutSuffix(sat, BitcoinUnit.LOCAL_CURRENCY, false);
      }
      case BitcoinUnit.SATS:
        return formatBalanceWithoutSuffix(Number(amount), BitcoinUnit.LOCAL_CURRENCY, false);
      case BitcoinUnit.LOCAL_CURRENCY: {
        let res: string = '';
        if (conversionCache[amount + BitcoinUnit.LOCAL_CURRENCY]) {
          // cache hit! we reuse old value that supposedly doesn't have rounding errors
          const sats = conversionCache[amount + BitcoinUnit.LOCAL_CURRENCY];
          res = satoshiToBTC(Number(sats));
        } else {
          res = fiatToBTC(Number(amount));
        }
        res = removeTrailingZeros(res);
        return `${res} ${loc.units[BitcoinUnit.BTC]}`;
      }
    }
  }, [amount, unit]);

  useEffect(() => {
    (async () => {
      if (await isRateOutdated()) {
        const recent = await mostRecentFetchedRate();
        setOutdatedRefreshRate(recent);
      }
    })();
  }, []);

  const updateRate = useCallback(async () => {
    try {
      await updateExchangeRate();
    } finally {
      setIsRateBeingUpdatedLocal(false);
      if (await isRateOutdated()) {
        const recent = await mostRecentFetchedRate();
        setOutdatedRefreshRate(recent);
      } else {
        setOutdatedRefreshRate(undefined);
      }
    }
  }, []);

  const changeAmountUnit = useCallback(() => {
    let previousUnit = unit;
    let newUnit;
    // cycle through units BTC -> SAT -> LOCAL_CURRENCY -> BTC
    if (previousUnit === BitcoinUnit.BTC) {
      newUnit = BitcoinUnit.SATS;
    } else if (previousUnit === BitcoinUnit.SATS) {
      newUnit = BitcoinUnit.LOCAL_CURRENCY;
    } else if (previousUnit === BitcoinUnit.LOCAL_CURRENCY) {
      newUnit = BitcoinUnit.BTC;
    } else {
      newUnit = BitcoinUnit.BTC;
      previousUnit = BitcoinUnit.SATS;
    }

    /**
     * here we must recalculate old amont value (which was denominated in `previousUnit`) to new denomination `newUnit`
     * and fill this value in input box, so user can switch between, for example, 0.001 BTC <=> 100000 sats
     */
    let sats: string = '0';
    switch (previousUnit) {
      case BitcoinUnit.BTC:
        sats = new BigNumber(amount).multipliedBy(100000000).toString();
        break;
      case BitcoinUnit.SATS:
        sats = amount;
        break;
      case BitcoinUnit.LOCAL_CURRENCY:
        sats = new BigNumber(fiatToBTC(+amount)).multipliedBy(100000000).toString();
        break;
    }
    if (previousUnit === BitcoinUnit.LOCAL_CURRENCY && conversionCache[amount + previousUnit]) {
      // cache hit! we reuse old value that supposedly doesnt have rounding errors
      sats = conversionCache[amount + previousUnit];
    }

    const newInputValue = formatBalancePlain(+sats, newUnit, false);

    if (newUnit === BitcoinUnit.LOCAL_CURRENCY && previousUnit === BitcoinUnit.SATS) {
      // we cache conversion, so when we will need reverse conversion there wont be a rounding error
      conversionCache[newInputValue + newUnit] = amount;
    }
    onChangeText(newInputValue);
    onAmountUnitChange(newUnit);
  }, [amount, onChangeText, onAmountUnitChange, unit]);

  const handleTextInputOnPress = useCallback(() => {
    textInputRef?.current?.focus();
  }, []);

  const handleChangeText = useCallback(
    (text: string) => {
      text = text.trim();
      // The 0 shown before typing is a placeholder: the first digit replaces it.
      if ((amount === '0' || amount === '') && /^0\d/.test(text)) text = text.slice(1);
      if (unit !== BitcoinUnit.LOCAL_CURRENCY) {
        text = text.replace(',', '.');
        const split = text.split('.');
        if (split.length >= 2) {
          text = `${parseInt(split[0], 10)}.${split[1]}`;
        } else {
          text = `${parseInt(split[0], 10)}`;
        }

        text = unit === BitcoinUnit.BTC ? text.replace(/[^0-9.]/g, '') : text.replace(/[^0-9]/g, '');
      } else {
        text = text.replace(/,/gi, '.');
        if (text.split('.').length > 2) {
          // too many dots. stupid code to remove all but first dot:
          let rez = '';
          let first = true;
          for (const part of text.split('.')) {
            rez += part;
            if (first) {
              rez += '.';
              first = false;
            }
          }
          text = rez;
        }
        if (text.startsWith('0') && !(text.includes('.') || text.includes(','))) {
          text = text.replace(/^(0+)/g, '');
        }
        text = text.replace(/[^\d.,-]/g, ''); // remove all but numbers, dots & commas
        text = text.replace(/(\..*)\./g, '$1');
      }
      if (text.startsWith('.')) {
        text = '0.';
      }
      if (usesNativeMainnetWallet && text !== amount) triggerHapticFeedback(HapticFeedbackTypes.Selection);
      onChangeText(text);
    },
    [amount, onChangeText, unit],
  );

  const resetAmount = useCallback(async () => {
    if (await confirm(loc.send.reset_amount, loc.send.reset_amount_confirm)) {
      onChangeText('0');
    }
  }, [onChangeText]);

  const copyMaxEstimate = useCallback(() => {
    if (maxSendableAmount == null) return;
    const btcValue = removeTrailingZeros(new BigNumber(maxSendableAmount).dividedBy(100000000).toFixed(8));
    Clipboard.setString(btcValue);
    triggerHapticFeedback(HapticFeedbackTypes.Selection);
  }, [maxSendableAmount]);

  const handleSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const { selection } = event.nativeEvent;
      if (selection.start !== selection.end || selection.start !== amount.length) {
        textInputRef.current?.setNativeProps({ selection: { start: amount.length, end: amount.length } });
      }
    },
    [amount],
  );

  const isCryptoUnit = unit !== BitcoinUnit.LOCAL_CURRENCY;

  const amountCharacters = useMemo(() => measureAmountText.split(''), [measureAmountText]);
  // Q-Proof: every glyph gets a key that is never reused, so a digit typed again while its old copy is still
  // animating out always mounts fresh (a reused key could leave the new digit invisible).
  const glyphKeys = useRef<{ chars: string[]; keys: string[]; next: number }>({ chars: [], keys: [], next: 0 });
  const amountKeys = useMemo(() => {
    const prev = glyphKeys.current;
    const keys = amountCharacters.map((char, index) =>
      prev.chars[index] === char && prev.keys[index] ? prev.keys[index] : `g${prev.next++}`);
    glyphKeys.current = { chars: amountCharacters, keys, next: prev.next };
    return keys;
  }, [amountCharacters]);

  const displayJustifyContent = useMemo((): 'flex-start' | 'flex-end' | 'center' => {
    if (inputTextAlign === 'right') return 'flex-end';
    if (inputTextAlign === 'left') return 'flex-start';
    return 'center';
  }, [inputTextAlign]);

  const inputTextColor = usesNativeMainnetWallet
    ? disabled ? 'rgba(235,245,230,0.45)' : accentColor
    : disabled ? colors.buttonDisabledTextColor : colors.alternativeTextColor2;
  const isZero = !(parseFloat(amount) > 0);

  // Q-Proof: the light behind the number breathes up when there is an amount and flares on every keystroke.
  const glowLevel = useSharedValue(0.22);
  const lastAmount = useRef(amount);
  useEffect(() => {
    if (!usesNativeMainnetWallet) return;
    const base = isZero ? 0.22 : 0.62;
    if (lastAmount.current !== amount) {
      glowLevel.value = withSequence(withTiming(Math.min(1, base + 0.3), { duration: 90 }), withTiming(base, { duration: 520 }));
    } else {
      glowLevel.value = withTiming(base, { duration: 400 });
    }
    lastAmount.current = amount;
  }, [amount, isZero, glowLevel]);
  const glowStyle = useAnimatedStyle(() => ({ opacity: glowLevel.value, transform: [{ scale: 0.92 + glowLevel.value * 0.12 }] }));

  const hiddenInputTextColor = Platform.OS === 'android' ? `${inputTextColor}00` : 'transparent';

  const inputTypography = {
    fontSize: inputFontSize,
    lineHeight: usesNativeMainnetWallet ? Math.round(inputFontSize * 1.14) : Math.round(inputFontSize * 1.15),
    minHeight: usesNativeMainnetWallet ? Math.round(inputFontSize * 1.14) + 6 : Math.round(inputFontSize * 1.15) + INPUT_VERTICAL_PADDING * 2,
    textAlign: inputTextAlign,
    ...(isCryptoUnit && {
      paddingLeft: INPUT_HORIZONTAL_PADDING + 4,
    }),
  };

  const stylesHook = {
    container: {
      marginLeft: usesNativeMainnetWallet || unit === BitcoinUnit.LOCAL_CURRENCY ? 0 : CRYPTO_CONTAINER_OFFSET,
    },
    localCurrency: { color: inputTextColor },
    input: {
      color: inputTextColor,
      ...inputTypography,
    },
    inputDisplay: {
      justifyContent: displayJustifyContent,
      ...(isCryptoUnit && {
        paddingLeft: INPUT_HORIZONTAL_PADDING + 4,
      }),
    },
    inputGlyph: {
      color: inputTextColor,
      fontSize: inputTypography.fontSize,
      lineHeight: inputTypography.lineHeight,
      ...(usesNativeMainnetWallet && {
        fontWeight: '700' as const,
        textShadowColor: glowColor + '8c',
        textShadowRadius: isZero ? 6 : 10,
        textShadowOffset: { width: 0, height: 0 },
        // iOS clips a text shadow to the text's own frame, so give the glow room around each glyph.
        paddingHorizontal: 34,
        marginHorizontal: -34,
        paddingVertical: 30,
        marginVertical: -30,
        ...(isZero && { color: accentColor + '70' }),
      }),
    },
    inputTransparent: {
      color: hiddenInputTextColor,
    },
    cryptoCurrency: usesNativeMainnetWallet
      ? { color: inputTextColor, opacity: isZero ? 0.4 : 0.75, fontSize: Math.max(17, Math.round(inputFontSize * 0.32)), marginLeft: 6 }
      : { color: inputTextColor },
  };

  const canSwap = !disabled && amount !== BitcoinUnit.MAX;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={loc._.enter_amount} disabled={disabled} onPress={handleTextInputOnPress}>
      <View style={styles.root}>
        {usesNativeMainnetWallet && (
          <Animated.View pointerEvents="none" style={[styles.qproofGlow, glowStyle]}>
            {/* One centred soft light, so it always sits right behind the number. */}
            <Svg width={windowWidth} height={220}>
              <Defs>
                <RadialGradient id="qproof-amount-glow" cx="50%" cy="50%" rx="50%" ry="50%">
                  <Stop offset="0" stopColor={glowColor} stopOpacity={0.55} />
                  <Stop offset="0.45" stopColor={glowColor} stopOpacity={0.2} />
                  <Stop offset="1" stopColor={glowColor} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Ellipse cx={windowWidth / 2} cy={110} rx={windowWidth * 0.46} ry={78} fill="url(#qproof-amount-glow)" />
            </Svg>
          </Animated.View>
        )}
        {!usesNativeMainnetWallet && !disabled && <View style={styles.sideRail} />}
        <View style={styles.flex}>
          <Animated.View style={[styles.container, usesNativeMainnetWallet && styles.qproofAmount, stylesHook.container]}>
            {unit === BitcoinUnit.LOCAL_CURRENCY && amount !== BitcoinUnit.MAX && (
              <Text style={[styles.localCurrency, stylesHook.localCurrency]}>{getCurrencySymbol()}</Text>
            )}
            {amount !== BitcoinUnit.MAX ? (
              <Animated.View layout={sizerLayoutTransition} style={styles.inputSizer}>
                <Text
                  style={[styles.input, styles.inputMeasure, stylesHook.input, androidFontPaddingStyle]}
                  numberOfLines={1}
                  allowFontScaling={false}
                  accessible={false}
                  importantForAccessibility="no-hide-descendants"
                >
                  {measureAmountText}
                </Text>
                <Animated.View layout={usesNativeMainnetWallet ? qproofLayoutTransition : charLayoutTransition} style={[styles.inputDisplay, stylesHook.inputDisplay]} pointerEvents="none">
                  {amountCharacters.map((char, index) => (
                    <Animated.Text
                      key={usesNativeMainnetWallet ? amountKeys[index] : index}
                      entering={usesNativeMainnetWallet ? qproofCharEntering : charEntering}
                      exiting={usesNativeMainnetWallet ? qproofCharExiting : charExiting}
                      layout={usesNativeMainnetWallet ? qproofLayoutTransition : charLayoutTransition}
                      allowFontScaling={false}
                      style={[styles.inputGlyph, stylesHook.inputGlyph, androidFontPaddingStyle]}
                    >
                      {char}
                    </Animated.Text>
                  ))}
                </Animated.View>
                <TextInput
                  {...otherProps}
                  allowFontScaling={false}
                  underlineColorAndroid="transparent"
                  onSelectionChange={handleSelectionChange}
                  testID="BitcoinAmountInput"
                  keyboardType="numeric"
                  onChangeText={handleChangeText}
                  placeholder="0"
                  maxLength={maxLength}
                  ref={textInputRef}
                  editable={!isLoading && !disabled}
                  value={displayAmount}
                  placeholderTextColor={inputTextColor}
                  cursorColor={inputTextColor}
                  caretHidden={usesNativeMainnetWallet}
                  selectionColor={inputTextColor}
                  style={[
                    styles.input,
                    styles.inputOverlay,
                    stylesHook.input,
                    stylesHook.inputTransparent,
                    androidFontPaddingStyle,
                    styleOverride,
                  ]}
                />
              </Animated.View>
            ) : (
              <Pressable onPress={resetAmount} style={styles.maxPressable}>
                <Text numberOfLines={1} style={[styles.input, styles.maxLabel, stylesHook.input]}>
                  {BitcoinUnit.MAX}
                </Text>
                {maxSendableAmount != null && (
                  <Text style={[styles.maxEstimate, stylesHook.localCurrency]} onLongPress={copyMaxEstimate}>
                    {(isMaxAmountEstimate ? '≈ ' : '') +
                      removeTrailingZeros(new BigNumber(maxSendableAmount).dividedBy(100000000).toFixed(8)) +
                      ' ' +
                      loc.units[BitcoinUnit.BTC]}
                  </Text>
                )}
              </Pressable>
            )}
            {unit !== BitcoinUnit.LOCAL_CURRENCY && amount !== BitcoinUnit.MAX && (
              <Text style={[styles.cryptoCurrency, stylesHook.cryptoCurrency]}>{loc.units[unit]}</Text>
            )}
          </Animated.View>
          {usesNativeMainnetWallet ? (
            <TouchableOpacity style={styles.conversion} disabled={!canSwap} onPress={changeAmountUnit}
              testID="changeAmountUnitButton" accessibilityRole="button" accessibilityLabel={loc._.change_input_currency}>
              <View style={styles.conversionPill}>
                <Text style={[styles.secondaryText, styles.qproofSecondary]}>{secondaryDisplayCurrency}</Text>
                {canSwap && <Image source={require('../img/round-compare-arrows-24-px.png')}
                  style={[styles.conversionIcon, { tintColor: '#b9c8bc' }]} accessible={false} />}
              </View>
            </TouchableOpacity>
          ) : (
            <View style={styles.secondaryRoot}>
              <Text style={styles.secondaryText} selectable>{secondaryDisplayCurrency}</Text>
            </View>
          )}
        </View>
        {!usesNativeMainnetWallet && !disabled &&
          (amount !== BitcoinUnit.MAX ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={loc._.change_input_currency}
              testID="changeAmountUnitButton"
              style={[styles.sideRail, styles.changeAmountUnit]}
              onPress={changeAmountUnit}
            >
              <Image source={require('../img/round-compare-arrows-24-px.png')} />
            </TouchableOpacity>
          ) : (
            <View style={styles.sideRail} />
          ))}
      </View>
      {outdatedRefreshRate && (
        <View style={[styles.outdatedRateContainer, usesNativeMainnetWallet && styles.qproofRateRow]}>
          <Badge badgeStyle={styles.warningBadge} />
          <BlueText style={usesNativeMainnetWallet ? [styles.qproofRateText, { color: colors.alternativeTextColor }] : styles.rateText}>
            {loc.formatString(loc.send.outdated_rate, { date: dayjs(outdatedRefreshRate.LastUpdated).format('l LT') })}
          </BlueText>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={loc._.refresh}
            onPress={updateRate}
            disabled={isRateBeingUpdatedLocal}
            style={[usesNativeMainnetWallet && styles.rateButton, isRateBeingUpdatedLocal && styles.disabledButton]}
          >
            <Icon name="arrows-rotate" type="font-awesome-6" size={16} color={colors.buttonAlternativeTextColor} />
          </TouchableOpacity>
        </View>
      )}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  root: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  flex: {
    flex: 1,
    overflow: 'visible',
  },
  sideRail: {
    width: SWAP_ICON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  rateText: { marginHorizontal: 8 },
  warningBadge: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#fc990e',
  },
  disabledButton: {
    opacity: 0.5,
  },
  outdatedRateContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    margin: 16,
  },
  qproofRateRow: { marginVertical: 0, marginHorizontal: 16, gap: 8 },
  qproofRateText: { fontSize: 13, flexShrink: 1 },
  rateButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  conversion: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  conversionIcon: { width: 15, height: 15 },
  qproofAmount: { paddingTop: 18, paddingBottom: 6 },
  qproofGlow: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 44, alignItems: 'center', justifyContent: 'center' },
  conversionPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 34, borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.12)',
  },
  qproofSecondary: { color: '#c3d1c6', fontSize: 15 },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    alignContent: 'space-between',
    justifyContent: 'center',
    paddingTop: 16,
    paddingBottom: 2,
    overflow: 'visible',
  },
  localCurrency: {
    fontSize: 18,
    marginRight: 2,
    fontWeight: 'bold',
    alignSelf: 'center',
    justifyContent: 'center',
  },
  inputSizer: {
    maxWidth: MAX_INPUT_WIDTH,
    position: 'relative',
    overflow: 'visible',
  },
  input: {
    fontWeight: 'bold',
    fontVariant: ['tabular-nums'],
    margin: 0,
    borderWidth: 0,
    paddingHorizontal: INPUT_HORIZONTAL_PADDING,
    paddingVertical: INPUT_VERTICAL_PADDING,
  },
  inputGlyph: {
    fontWeight: 'bold',
    fontVariant: ['tabular-nums'],
    margin: 0,
    padding: 0,
  },
  inputMeasure: {
    opacity: 0,
  },
  inputDisplay: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: INPUT_HORIZONTAL_PADDING,
    paddingVertical: INPUT_VERTICAL_PADDING,
    zIndex: 1,
  },
  inputOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 2,
  },
  cryptoCurrency: {
    fontSize: 15,
    marginLeft: 2,
    fontWeight: '600',
    alignSelf: 'center',
    justifyContent: 'center',
  },
  secondaryRoot: {
    alignItems: 'center',
    marginBottom: 22,
  },
  secondaryText: {
    fontSize: 16,
    color: '#9BA0A9',
    fontWeight: '600',
  },
  maxEstimate: {
    fontSize: 16,
    textAlign: 'center',
    marginTop: 4,
  },
  maxPressable: {
    alignItems: 'center',
    flexShrink: 0,
  },
  maxLabel: {
    flexShrink: 0,
  },
  changeAmountUnit: {
    paddingVertical: 16,
  },
});
