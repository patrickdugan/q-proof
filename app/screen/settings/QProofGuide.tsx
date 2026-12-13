import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import Button from '../../components/Button';
import { SettingsFootnote, SettingsScrollView, SettingsSection } from '../../components/SettingsSection';
import { useTheme } from '../../components/themes';
import loc from '../../loc';

const QProofGuide: React.FC = () => {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const [index, setIndex] = useState(0);
  const steps = [
    [loc.qproof.guide_1_title, loc.qproof.guide_1_tap, loc.qproof.guide_1_result, loc.qproof.guide_1_say],
    [loc.qproof.guide_2_title, loc.qproof.guide_2_tap, loc.qproof.guide_2_result, loc.qproof.guide_2_say],
    [loc.qproof.guide_3_title, loc.qproof.guide_3_tap, loc.qproof.guide_3_result, loc.qproof.guide_3_say],
    [loc.qproof.guide_4_title, loc.qproof.guide_4_tap, loc.qproof.guide_4_result, loc.qproof.guide_4_say],
    [loc.qproof.guide_5_title, loc.qproof.guide_5_tap, loc.qproof.guide_5_result, loc.qproof.guide_5_say],
    [loc.qproof.guide_6_title, loc.qproof.guide_6_tap, loc.qproof.guide_6_result, loc.qproof.guide_6_say],
    [loc.qproof.guide_7_title, loc.qproof.guide_7_tap, loc.qproof.guide_7_result, loc.qproof.guide_7_say],
    [loc.qproof.guide_8_title, loc.qproof.guide_8_tap, loc.qproof.guide_8_result, loc.qproof.guide_8_say],
    [loc.qproof.guide_9_title, loc.qproof.guide_9_tap, loc.qproof.guide_9_result, loc.qproof.guide_9_say],
    [loc.qproof.guide_10_title, loc.qproof.guide_10_tap, loc.qproof.guide_10_result, loc.qproof.guide_10_say],
  ];
  const [title, tap, result, say] = steps[index];
  const theme = StyleSheet.create({ text: { color: colors.foregroundColor }, accent: { color: colors.successCheck } });
  return (
    <SettingsScrollView testID="QProofGuideScreen">
      <View style={styles.intro}>
        <Text style={[styles.title, theme.text]}>{loc.qproof.guide_title}</Text>
        <SettingsFootnote>{loc.qproof.guide_intro}</SettingsFootnote>
      </View>
      <SettingsSection title={`${loc.qproof.step} ${index + 1} / ${steps.length}`}>
        <View style={styles.body}>
          <Text style={[styles.heading, theme.text]} accessibilityRole="header">
            {title}
          </Text>
          <Text style={[styles.label, theme.accent]}>{loc.qproof.guide_tap}</Text>
          <Text style={[styles.copy, theme.text]}>{tap}</Text>
          <Text style={[styles.label, theme.accent]}>{loc.qproof.guide_result}</Text>
          <Text style={[styles.copy, theme.text]}>{result}</Text>
          <Text style={[styles.label, theme.accent]}>{loc.qproof.guide_say}</Text>
          <Text style={[styles.quote, theme.text]}>{say}</Text>
          <Button
            title={index === steps.length - 1 ? loc.qproof.guide_restart : loc.qproof.guide_next}
            onPress={() => setIndex(index === steps.length - 1 ? 0 : index + 1)}
            testID="QProofGuideNext"
          />
          {index > 0 && <Button title={loc.qproof.guide_previous} onPress={() => setIndex(index - 1)} testID="QProofGuidePrevious" />}
        </View>
      </SettingsSection>
      <View style={styles.intro}>
        <Button title={loc.qproof.guide_open_wallets} onPress={() => navigation.navigate('WalletsList')} testID="QProofGuideWallets" />
        <SettingsFootnote>{loc.qproof.guide_limits}</SettingsFootnote>
      </View>
    </SettingsScrollView>
  );
};
const styles = StyleSheet.create({
  intro: { paddingHorizontal: 24, paddingBottom: 28, gap: 20 },
  title: { fontSize: 30, fontWeight: '700' },
  body: { padding: 20, gap: 16 },
  heading: { fontSize: 24, fontWeight: '600' },
  label: { fontSize: 14, fontWeight: '700' },
  copy: { fontSize: 17, lineHeight: 25 },
  quote: { fontSize: 17, lineHeight: 26, fontStyle: 'italic', marginBottom: 12 },
});
export default QProofGuide;
