import React from 'react';
import { StatusBar, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import QProofBackdrop from '../../components/QProofBackdrop';
import QProofGlow, { QPROOF_GLOW_WIDTH } from '../../components/QProofGlow';
import QProofLiquidGlass from '../../components/QProofLiquidGlass';
import QProofBrand from '../../components/icons/QProofBrand';
import { qproofStyle } from '../../components/qproofStyle';
import loc from '../../loc';
import QProofGlassPanel from './QProofGlassPanel';
import QProofPressable from './QProofPressable';
import { qproofEnter } from './qproofMotion';

/**
 * First-launch screen, shown while there are no wallets. Both paths end the same way: a Bitcoin wallet
 * with its recovery words, plus a Q-Proof key with its own, separate recovery words.
 */
export default function QProofWelcome({ onCreate, onImport }: { onCreate: () => void; onImport: () => void }) {
  const insets = useSafeAreaInsets();
  const copy = loc.qproof_onboarding;
  return (
    <View style={styles.screen} testID="QProofWelcome">
      <StatusBar barStyle="light-content" />
      <QProofBackdrop glow />
      <QProofGlow width={QPROOF_GLOW_WIDTH * 1.2} centerY={insets.top + 170} opacity={0.6} />
      <View style={[styles.content, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + 20 }]}>
        <Animated.View entering={qproofEnter(0, 14)} style={styles.hero}>
          <QProofBrand iconOnly dark width={64} />
          <Text style={styles.title} accessibilityRole="header">{copy.title}</Text>
          <Text style={styles.body}>{copy.body}</Text>
        </Animated.View>

        <Animated.View entering={qproofEnter(90, 12)}>
          <QProofGlassPanel dark style={styles.steps}>
            <Step n={1} title={copy.step_wallet} detail={copy.step_wallet_detail} />
            <Step n={2} title={copy.step_key} detail={copy.step_key_detail} />
          </QProofGlassPanel>
        </Animated.View>

        <View style={styles.spacer} />

        <Animated.View entering={qproofEnter(170, 10)} style={styles.actions}>
          <QProofPressable accessibilityRole="button" onPress={onCreate} style={styles.primary} testID="QProofWelcomeCreate">
            <View style={styles.primaryTint} />
            <QProofLiquidGlass radius={qproofStyle.radius.pill} />
            <Text style={styles.primaryLabel}>{copy.create}</Text>
          </QProofPressable>
          <QProofPressable accessibilityRole="button" onPress={onImport} style={styles.secondary} testID="QProofWelcomeImport">
            <View style={styles.secondaryTint} />
            <QProofLiquidGlass radius={qproofStyle.radius.pill} strength={0.55} />
            <Text style={styles.secondaryLabel}>{copy.import}</Text>
          </QProofPressable>
          <Text style={styles.warning} testID="QProofWelcomeWarning">
            {copy.warning}
          </Text>
          <Text style={styles.footnote}>{copy.footnote}</Text>
        </Animated.View>
      </View>
    </View>
  );
}

function Step({ n, title, detail }: { n: number; title: string; detail: string }) {
  return (
    <View style={styles.step}>
      <View style={styles.badge}><Text style={styles.badgeText}>{n}</Text></View>
      <View style={styles.stepText}>
        <Text style={styles.stepTitle}>{title}</Text>
        <Text style={styles.stepDetail}>{detail}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flex: 1, paddingHorizontal: qproofStyle.spacing.screen },
  hero: { alignItems: 'center', gap: 14, marginBottom: 28 },
  title: { color: '#f3f8ed', fontSize: 32, fontWeight: '700', textAlign: 'center', letterSpacing: -0.4 },
  body: { color: '#b3c4b8', fontSize: 16, lineHeight: 23, textAlign: 'center', maxWidth: 330 },
  steps: { backgroundColor: 'rgba(16,23,18,0.82)', borderWidth: StyleSheet.hairlineWidth, borderColor: '#2b3b30', padding: 18, gap: 18 },
  step: { flexDirection: 'row', gap: 14, alignItems: 'flex-start' },
  badge: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(167,255,88,0.14)', alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#b8ff75', fontWeight: '700', fontSize: 14 },
  stepText: { flex: 1, gap: 3 },
  stepTitle: { color: '#f3f8ed', fontSize: 16, fontWeight: '600' },
  stepDetail: { color: '#a0b2a5', fontSize: 14, lineHeight: 20 },
  spacer: { flex: 1, minHeight: 24 },
  actions: { gap: 12 },
  primary: { height: qproofStyle.size.action, borderRadius: qproofStyle.radius.pill, alignItems: 'center', justifyContent: 'center',
    shadowColor: '#a7ff58', shadowOpacity: 0.4, shadowRadius: 18, shadowOffset: { width: 0, height: 0 } },
  primaryTint: { ...StyleSheet.absoluteFill, borderRadius: qproofStyle.radius.pill, backgroundColor: '#a7ff58', opacity: 0.92 },
  primaryLabel: { color: '#16200d', fontSize: 17, fontWeight: '700' },
  secondary: { height: qproofStyle.size.action, borderRadius: qproofStyle.radius.pill, alignItems: 'center', justifyContent: 'center' },
  secondaryTint: { ...StyleSheet.absoluteFill, borderRadius: qproofStyle.radius.pill, backgroundColor: '#18221c', opacity: 0.85 },
  secondaryLabel: { color: '#e8f0e9', fontSize: 17, fontWeight: '600' },
  warning: { color: '#ffcf7a', fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 4 },
  footnote: { color: '#7f9184', fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 4 },
});
