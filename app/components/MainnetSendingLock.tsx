import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from './themes';
import { SettingsListItem, SettingsSection } from './SettingsSection';
import {
  LOCKED_TEXT, UNLOCK_SENTENCE, mainnetUnlockAvailable, isMainnetSendingUnlocked, lockMainnetSending, matchesSentence, subscribeToMainnetLock, typedOnly,
  unlockMainnetSending,
} from '../blue_modules/qproof/mainnet-lock';

/**
 * Settings section for the mainnet sending lock. The sentence must be typed in full:
 * the field refuses paste and autocorrect, and accepts one character at a time.
 */
export const MainnetSendingLock: React.FC = () => {
  const { colors } = useTheme();
  const [unlocked, setUnlocked] = useState(false);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    void isMainnetSendingUnlocked().then(setUnlocked);
    return subscribeToMainnetLock(setUnlocked);
  }, []);
  const text = { color: colors.foregroundColor };
  const muted = { color: colors.alternativeTextColor };
  if (!mainnetUnlockAvailable()) {
    // No unlock until the outside audit passes; Settings shows only the passage.
    return (
      <SettingsSection title="Mainnet sending">
        <View style={styles.box}>
          <Text style={[styles.body, text]}>{LOCKED_TEXT}</Text>
        </View>
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Mainnet sending">
      {unlocked ? (
        <SettingsListItem
          title="Unlocked, at your own risk"
          subtitle="Sending on Bitcoin's main network is on. Tap to lock it again."
          onPress={() => { setTyped(''); void lockMainnetSending(); }}
          testID="QProofMainnetLockAgain"
          bottomDivider={false}
        />
      ) : (
        <View style={styles.box}>
          <Text style={[styles.body, text]}>{LOCKED_TEXT}</Text>
          <Text style={[styles.label, muted]}>Type this sentence in full:</Text>
          <Text style={[styles.sentence, text]} selectable={false}>{UNLOCK_SENTENCE}</Text>
          <TextInput
            testID="QProofMainnetUnlockInput"
            style={[styles.input, text, { borderColor: colors.formBorder }]}
            value={typed}
            onChangeText={next => setTyped(prev => typedOnly(prev, next))}
            contextMenuHidden
            autoCorrect={false}
            spellCheck={false}
            autoComplete="off"
            importantForAutofill="no"
            textContentType="none"
            multiline
          />
          {matchesSentence(typed) && (
            <SettingsListItem
              title="Unlock mainnet sending"
              onPress={() => { void unlockMainnetSending(typed); }}
              testID="QProofMainnetUnlock"
              bottomDivider={false}
            />
          )}
        </View>
      )}
    </SettingsSection>
  );
};

const styles = StyleSheet.create({
  box: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  body: { fontSize: 15, lineHeight: 21 },
  label: { fontSize: 13, marginTop: 4 },
  sentence: { fontSize: 15, lineHeight: 21, fontWeight: '600' },
  input: { minHeight: 72, borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 15, textAlignVertical: 'top' },
});
