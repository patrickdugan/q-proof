import React, { useEffect, useState } from "react";
import { ActivityIndicator, Linking, StyleSheet, Text, View } from "react-native";
import { qproofWebExplorerUrl, qproofExplorerTxUrl } from "../../blue_modules/qproof/registry-config";
import { networkLabel } from "../../blue_modules/qproof/network";
import { RouteProp, useRoute } from "@react-navigation/native";
import Animated from "react-native-reanimated";
import { qproofEnter } from "../wallets/qproofMotion";
import {
  inspectMainnetTransaction,
  type MainnetTransactionDetails,
} from "../../blue_modules/qproof/explorer";
import CopyTextToClipboard from "../../components/CopyTextToClipboard";
import SafeAreaScrollView from "../../components/SafeAreaScrollView";
import { useTheme } from "../../components/themes";
import loc from "../../loc";
import presentAlert from '../../components/Alert';
import type { DetailViewStackParamList } from "../../navigation/DetailViewStackParamList";
import QProofPressable from "../wallets/QProofPressable";

export default function QProofExplorer() {
  const { txid, confirmations } =
    useRoute<RouteProp<DetailViewStackParamList, "QProofExplorer">>().params;
  const { colors, dark } = useTheme();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<MainnetTransactionDetails | null>(null);
  const [failed, setFailed] = useState(false);
  const copy = loc.qproof_mainnet;
  const openWebsite = () => {
    const url = qproofExplorerTxUrl(txid);
    Linking.openURL(url).catch(() => presentAlert({ message: loc.transactions.open_url_error }));
  };

  useEffect(() => {
    let active = true;
    setFailed(false);
    setResult(null);
    inspectMainnetTransaction(txid)
      .then((value) => {
        if (active) setResult(value);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [txid, attempt]);

  const block = result?.block;
  const count = block ? block.tip - block.height + 1 : confirmations;
  const accent = dark ? "#baff70" : "#276316";
  const fg = { color: colors.foregroundColor };
  const muted = { color: colors.alternativeTextColor };
  const surface = { backgroundColor: colors.cardSectionBackground };
  const amount = (sats: number) => `${(sats / 1e8).toFixed(8)} BTC`;
  const line = (label: string, value: string) => (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, muted]}>{label}</Text>
      <Text style={fg}>{value}</Text>
    </View>
  );
  return (
    <SafeAreaScrollView
      contentContainerStyle={styles.content}
      testID="QProofExplorerScreen"
    >
      <Animated.View
        entering={qproofEnter()}
        style={[styles.panel, surface]}
      >
        <Text style={[styles.network, { color: accent }]}>{networkLabel()}</Text>
        <Text style={[styles.title, fg]}>{copy.transaction}</Text>
        <CopyTextToClipboard text={txid} style={[styles.hash, muted]} />
        {typeof count === "number" && (
          <Text style={[styles.status, { color: accent }]}>
            {count > 0 ? `${count} ${copy.confirmations}` : copy.unconfirmed}
          </Text>
        )}
        {block && line(copy.block, block.height.toLocaleString())}
      </Animated.View>
      {!result && !failed && (
        <ActivityIndicator accessibilityLabel={copy.loading} color={accent} />
      )}
      {failed && (
        <View style={[styles.panel, surface]}>
          <Text style={fg} accessibilityRole="alert">
            {copy.explorer_error}
          </Text>
          <QProofPressable
            accessibilityRole="button"
            onPress={() => setAttempt((value) => value + 1)}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{copy.retry}</Text>
          </QProofPressable>
        </View>
      )}
      {result && (
        <Animated.View
          entering={qproofEnter(45, 8)}
          style={styles.details}
          testID="QProofExplorerDetails"
        >
          <View style={[styles.panel, surface]}>
            {line(
              copy.fee,
              result.fee === null
                ? copy.unavailable
                : `${result.fee.toLocaleString()} sats`,
            )}
            {line(copy.size, `${result.size} vB`)}
          </View>
          <View style={[styles.panel, surface]}>
            <Text style={[styles.heading, fg]}>
              {copy.outputs} · {result.outputs.length}
            </Text>
            {result.outputs.map((output, index) => (
              <View key={index} style={styles.item}>
                <Text style={fg}>{amount(output.sats)}</Text>
                <CopyTextToClipboard
                  text={output.address ?? output.script ?? ""}
                  style={[styles.hash, muted]}
                />
              </View>
            ))}
          </View>
          <View style={[styles.panel, surface]}>
            <Text style={[styles.heading, fg]}>
              {copy.inputs} · {result.coinbase ? 1 : result.inputs.length}
            </Text>
            {result.coinbase && <Text style={muted}>{copy.block_reward}</Text>}
            {result.inputs.map((input, index) => (
              <View key={index} style={styles.item}>
                <CopyTextToClipboard
                  text={`${input.txid}:${input.index}`}
                  style={[styles.hash, muted]}
                />
              </View>
            ))}
          </View>
        </Animated.View>
      )}
      {!!qproofWebExplorerUrl() && (
        <QProofPressable accessibilityRole="link" onPress={openWebsite} style={styles.button} testID="QProofPublicExplorer">
          <Text style={styles.buttonText}>{copy.open_web_explorer}</Text>
        </QProofPressable>
      )}
    </SafeAreaScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 18, paddingVertical: 18, gap: 14 },
  details: { gap: 14 },
  panel: { padding: 17, borderRadius: 22, gap: 12 },
  title: { fontSize: 28, fontWeight: "700" },
  network: { fontSize: 13, fontWeight: "700" },
  status: { fontSize: 15, fontWeight: "600" },
  heading: { fontSize: 17, fontWeight: "700" },
  hash: {
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  rowLabel: { flexShrink: 1 },
  item: { gap: 4, paddingVertical: 5 },
  button: {
    minHeight: 46,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#baff70",
    borderRadius: 23,
  },
  buttonText: { color: "#16200d", fontWeight: "700" },
});
