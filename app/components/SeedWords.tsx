import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useTheme } from './themes';
import { qproofInnerRadius } from './qproofCorners';
import { useLocale } from '@react-navigation/native';

export const BACKUP_CARD_RADIUS = 22;
export const BACKUP_CARD_PADDING = 12;

const SeedWords = ({ seed, qproofCard = false, concealed = false }: { seed: string; qproofCard?: boolean; concealed?: boolean }) => {
  const words = seed.trim().split(/\s+/);
  const { colors } = useTheme();
  const { direction } = useLocale();

  const stylesHook = StyleSheet.create({
    word: {
      backgroundColor: colors.inputBackgroundColor,
      borderRadius: qproofCard ? qproofInnerRadius(BACKUP_CARD_RADIUS, BACKUP_CARD_PADDING, StyleSheet.hairlineWidth) : 4,
    },
    wortText: {
      color: colors.labelText,
    },
    secret: {
      flexDirection: direction === 'rtl' ? 'row-reverse' : 'row',
    },
  });

  if (qproofCard) {
    const rows = Array.from({ length: Math.ceil(words.length / 3) }, (_, index) => words.slice(index * 3, index * 3 + 3));
    return (
      <View style={styles.grid}>
        {rows.map((row, rowIndex) => (
          <View key={rowIndex} style={[styles.gridRow, stylesHook.secret]}>
            {row.map((word, columnIndex) => {
              const index = rowIndex * 3 + columnIndex + 1;
              return <View style={[styles.wordTile, stylesHook.word]} key={index} accessible accessibilityLabel={`${index}. ${concealed ? 'Hidden' : word}`}>
                <Text style={[styles.wordNumber, { color: colors.alternativeTextColor }]}>{String(index).padStart(2, '0')}</Text>
                <Text style={[styles.wordValue, { color: colors.foregroundColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{concealed ? '•••••' : word}</Text>
              </View>;
            })}
          </View>
        ))}
        {!concealed && <Text style={styles.hiddenText} testID="Secret" accessible={false}>{seed}</Text>}
      </View>
    );
  }

  return (
    <View style={[styles.secret, stylesHook.secret]}>
      {words.map((secret, index) => {
        const text = `${index + 1}. ${secret}  `;
        return (
          <View style={[styles.word, stylesHook.word]} key={index}>
            <Text style={[styles.wortText, stylesHook.wortText]} textBreakStrategy="simple">
              {text}
            </Text>
          </View>
        );
      })}
      <Text style={styles.hiddenText} testID="Secret">
        {seed}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  grid: { gap: 7 },
  gridRow: { gap: 7 },
  wordTile: { flex: 1, minWidth: 0, minHeight: 40, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', gap: 5 },
  wordNumber: { fontSize: 13, fontVariant: ['tabular-nums'] },
  wordValue: { flex: 1, fontSize: 16, fontWeight: '600' },
  word: {
    marginRight: 8,
    marginBottom: 8,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: 4,
  },
  wortText: {
    fontWeight: 'bold',
    textAlign: 'left',
    fontSize: 17,
  },
  secret: {
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  hiddenText: {
    height: 0,
    width: 0,
  },
});

export default SeedWords;
