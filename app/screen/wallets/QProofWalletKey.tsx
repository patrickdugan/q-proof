import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, TextInput, View } from "react-native";
import { RouteProp, useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { qproofInnerRadius } from "../../components/qproofCorners";
import QProofBackdrop from "../../components/QProofBackdrop";
import { qproofStyle } from "../../components/qproofStyle";
import { QProofCardMaterial } from "./QProofMainPage";
import QProofBrand from "../../components/icons/QProofBrand";
import Animated from "react-native-reanimated";
import { qproofEnter, qproofLayout } from "./qproofMotion";
import {
  createWalletKey,
  markProtectedSince,
  readWalletKey,
  restoreWalletKey,
  validWalletKeyWords,
  walletKeyWords,
} from "../../blue_modules/qproof/wallet-key";
import { useScreenProtect } from "../../hooks/useScreenProtect";
import { keyAlgorithm, type Identity } from "../../blue_modules/qproof/crypto";
import CopyTextToClipboard from "../../components/CopyTextToClipboard";
import SafeAreaScrollView from "../../components/SafeAreaScrollView";
import { useTheme } from "../../components/themes";
import { useStorage } from "../../hooks/context/useStorage";
import { unlockWithBiometrics, useBiometrics } from "../../hooks/useBiometrics";
import type { DetailViewStackParamList } from "../../navigation/DetailViewStackParamList";
import { Chain } from "../../models/bitcoinUnits";
import loc from "../../loc";
import QProofPressable from "./QProofPressable";

export default function QProofWalletKey() {
  const { walletID, onboarding = false } =
    useRoute<RouteProp<DetailViewStackParamList, "QProofWalletKey">>().params;
  const navigation = useNavigation<NativeStackNavigationProp<DetailViewStackParamList, "QProofWalletKey">>();
  const { enableScreenProtect, disableScreenProtect } = useScreenProtect();
  const [words, setWords] = useState<string[] | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreText, setRestoreText] = useState("");
  const [restoreError, setRestoreError] = useState(false);
  const wallet = useStorage().wallets.find(
    (item) => item.getID() === walletID && item.chain === Chain.ONCHAIN,
  );
  const { colors, dark } = useTheme();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const [key, setKey] = useState<Identity | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const mounted = useRef(false);
  const creating = useRef(false);
  const copy = loc.qproof_mainnet;

  useEffect(() => {
    mounted.current = true;
    setBusy(true);
    setError(false);
    setKey(null);
    readWalletKey(walletID)
      .then((value) => {
        if (value) void markProtectedSince(walletID);
        if (mounted.current) setKey(value);
      })
      .catch(() => {
        if (mounted.current) setError(true);
      })
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
    return () => {
      mounted.current = false;
    };
  }, [walletID]);

  const create = async () => {
    if (creating.current || !wallet) return;
    creating.current = true;
    setBusy(true);
    setError(false);
    try {
      if (
        (await isBiometricUseCapableAndEnabled()) &&
        !(await unlockWithBiometrics())
      )
        return;
      const next = await createWalletKey(walletID);
      if (mounted.current) {
        setKey(next);
        // The key's own recovery words are shown right away, once, while the user is here to write them down.
        setWords(await walletKeyWords(walletID));
      }
    } catch {
      if (mounted.current) setError(true);
    } finally {
      creating.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const toggleWords = async () => {
    if (words) return setWords(null);
    if ((await isBiometricUseCapableAndEnabled()) && !(await unlockWithBiometrics())) return;
    try {
      const next = await walletKeyWords(walletID);
      if (mounted.current) setWords(next);
    } catch {
      if (mounted.current) setError(true);
    }
  };

  const restore = async () => {
    if (!validWalletKeyWords(restoreText)) return setRestoreError(true);
    setBusy(true);
    setRestoreError(false);
    try {
      const next = await restoreWalletKey(walletID, restoreText);
      if (mounted.current) {
        setKey(next);
        setRestoring(false);
        setRestoreText("");
      }
    } catch {
      if (mounted.current) setRestoreError(true);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  // Recovery words must never end up in screenshots or the app switcher.
  useEffect(() => {
    if (words || restoring) void enableScreenProtect();
    else void disableScreenProtect();
    return () => {
      void disableScreenProtect();
    };
  }, [words, restoring, enableScreenProtect, disableScreenProtect]);

  const finish = () => navigation.popToTop();

  if (!wallet)
    return onboarding ? (
      <View style={styles.screen}>
        <QProofBackdrop glow />
        <ActivityIndicator style={styles.waiting} color={colors.foregroundColor} accessibilityLabel={copy.loading} />
      </View>
    ) : (
      <Text style={{ color: colors.foregroundColor }}>
        {copy.wallet_unavailable}
      </Text>
    );
  return (
    <View style={styles.screen}>
      <QProofBackdrop glow />
      <SafeAreaScrollView style={styles.transparent}
      contentContainerStyle={styles.content}
      testID="QProofWalletKeyScreen"
    >
      {/* Entering and layout animations on one view can stop part-way on iOS (card left faded and clipped). */}
      <Animated.View entering={qproofEnter()}>
      <Animated.View
        layout={qproofLayout}
        style={[
          styles.panel,
          { backgroundColor: colors.cardSectionBackground },
        ]}
      >
        {dark && <QProofCardMaterial />}
        {onboarding && <Text style={[styles.stepLabel]}>{copy.onboarding_step}</Text>}
        <View style={styles.keyHeading}>
          <QProofBrand iconOnly dark={dark} width={37} />
          <Text style={[styles.title, { color: colors.foregroundColor }]}>{wallet.getLabel()}</Text>
        </View>
        <Text style={[styles.name, { color: colors.alternativeTextColor }]}>
          {copy.key_description}
        </Text>
        {busy && (
          <ActivityIndicator
            color={colors.foregroundColor}
            accessibilityLabel={copy.loading}
          />
        )}
        {error && (
          <Text
            accessibilityRole="alert"
            style={{ color: colors.foregroundColor }}
          >
            {copy.key_error}
          </Text>
        )}
        {key && (
          <Animated.View entering={qproofEnter(35, 7)} style={styles.key} testID="QProofWalletKeyReady">
            <Text style={[styles.label, { color: colors.foregroundColor }]}>
              {copy.key_ready} · {key.algorithm ?? keyAlgorithm(key.public_key)}
            </Text>
            <Text style={{ color: colors.alternativeTextColor }}>
              {copy.key_fingerprint}
            </Text>
            <CopyTextToClipboard
              text={key.key_id}
              style={[styles.fingerprint, { color: colors.foregroundColor }]}
            />
            <Text style={[styles.auto, { color: colors.alternativeTextColor }]}>{copy.key_auto}</Text>
            {words && (
              <Animated.View entering={qproofEnter(0, 6)} style={styles.words} testID="QProofWalletKeyWords">
                <Text style={[styles.label, { color: colors.foregroundColor }]}>{copy.key_words_title}</Text>
                <View style={styles.wordGrid}>
                  {words.map((word, i) => (
                    <View key={i} style={styles.word}>
                      <Text style={styles.wordIndex}>{i + 1}</Text>
                      <Text style={styles.wordText} selectable={false}>{word}</Text>
                    </View>
                  ))}
                </View>
                <Text style={[styles.note, styles.noteTight, { color: colors.alternativeTextColor }]}>{copy.key_words_note}</Text>
              </Animated.View>
            )}
            {!onboarding && (
              <QProofPressable accessibilityRole="button" onPress={toggleWords} style={styles.secondaryButton} testID="QProofShowKeyWords">
                <Text style={styles.secondaryLabel}>{words ? copy.key_words_hide : copy.key_words_show}</Text>
              </QProofPressable>
            )}
            {onboarding && (
              <QProofPressable accessibilityRole="button" onPress={finish} style={styles.button} testID="QProofOnboardingDone">
                <Text style={styles.buttonLabel}>{copy.key_words_done}</Text>
              </QProofPressable>
            )}
          </Animated.View>
        )}
        {!key && !busy && !restoring && (
          <>
            <QProofPressable
              accessibilityRole="button"
              onPress={create}
              style={styles.button}
              testID="QProofCreateWalletKey"
            >
              <Text style={styles.buttonLabel}>{copy.create_key}</Text>
            </QProofPressable>
            <QProofPressable accessibilityRole="button" onPress={() => setRestoring(true)} style={styles.secondaryButton} testID="QProofRestoreWalletKey">
              <Text style={styles.secondaryLabel}>{copy.key_restore}</Text>
            </QProofPressable>
          </>
        )}
        {!key && restoring && (
          <Animated.View entering={qproofEnter(0, 6)} style={styles.key}>
            <TextInput
              value={restoreText}
              onChangeText={text => { setRestoreText(text); setRestoreError(false); }}
              placeholder={copy.key_restore_placeholder}
              placeholderTextColor={colors.placeholderTextColor}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              secureTextEntry={false}
              importantForAutofill="no"
              style={[styles.restoreInput, { color: colors.foregroundColor, borderColor: restoreError ? "#ff9c91" : colors.formBorder }]}
              testID="QProofRestoreWords"
            />
            {restoreError && <Text accessibilityRole="alert" style={styles.restoreError}>{copy.key_restore_invalid}</Text>}
            <QProofPressable accessibilityRole="button" onPress={restore} style={styles.button}>
              <Text style={styles.buttonLabel}>{copy.key_restore_confirm}</Text>
            </QProofPressable>
          </Animated.View>
        )}
      </Animated.View>
      </Animated.View>
      <Text style={[styles.note, { color: colors.alternativeTextColor }]}>
        {copy.key_scope}
      </Text>
      </SafeAreaScrollView>
    </View>
  );
}

const KEY_CARD_RADIUS = qproofStyle.radius.card;
const KEY_CARD_PADDING = 22;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  keyHeading: { flexDirection: 'row', alignItems: 'center', gap: qproofStyle.spacing.group },
  content: { paddingHorizontal: 20, paddingVertical: 20, gap: 18 },
  panel: { padding: KEY_CARD_PADDING, borderRadius: KEY_CARD_RADIUS, overflow: "hidden", gap: 14 },
  title: { flexShrink: 1, fontSize: 26, fontWeight: "700" },
  name: { fontSize: 16, lineHeight: 23 },
  key: { gap: 9, paddingTop: 6 },
  label: { fontSize: 17, fontWeight: "700" },
  fingerprint: { fontSize: 12, fontVariant: ["tabular-nums"] },
  note: { marginHorizontal: 4, fontSize: 14, lineHeight: 21 },
  button: {
    minHeight: 50,
    borderRadius: qproofInnerRadius(KEY_CARD_RADIUS, KEY_CARD_PADDING),
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#baff70",
  },
  buttonLabel: { color: "#16200d", fontSize: 16, fontWeight: "700" },
  secondaryButton: {
    minHeight: 46,
    borderRadius: qproofInnerRadius(KEY_CARD_RADIUS, KEY_CARD_PADDING),
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.07)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(255,255,255,0.16)",
  },
  secondaryLabel: { color: "#e8f0e9", fontSize: 15, fontWeight: "600" },
  auto: { fontSize: 14, lineHeight: 20 },
  words: { gap: 12, paddingTop: 4 },
  wordGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  word: { flexBasis: "30%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 8, paddingHorizontal: 10,
    borderRadius: 12, backgroundColor: "rgba(0,0,0,0.28)" },
  wordIndex: { color: "#7f9184", fontSize: 12, width: 18, fontVariant: ["tabular-nums"] },
  wordText: { color: "#f3f8ed", fontSize: 15, fontWeight: "600" },
  noteTight: { marginHorizontal: 0 },
  stepLabel: { color: "#b8ff75", fontSize: 13, fontWeight: "600", letterSpacing: 0.3 },
  restoreInput: { minHeight: 110, borderWidth: 1, borderRadius: 16, padding: 14, fontSize: 15, lineHeight: 22, textAlignVertical: "top" },
  restoreError: { color: "#ff9c91", fontSize: 14 },
  waiting: { marginTop: 160 },
});
