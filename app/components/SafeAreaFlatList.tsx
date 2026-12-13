import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { StyleSheet, FlatList, FlatListProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from './themes';
import { QProofSoftTop } from './QProofScrollFade';
import QProofBackdrop from './QProofBackdrop';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';

interface SafeAreaFlatListProps<ItemT> extends FlatListProps<ItemT> {
  headerHeight?: number;
  floatingButtonHeight?: number;
  fadeTop?: boolean;
}

const SafeAreaFlatList = <ItemT,>(props: SafeAreaFlatListProps<ItemT>) => {
  const { style, contentContainerStyle, headerHeight = 0, floatingButtonHeight = 0, fadeTop = false, ...otherProps } = props;
  const { colors } = useTheme();
  const [scrolled, setScrolled] = useState(false);
  // Native headers (large titles, search bars) sit over the list; the fade must start where they end.
  const [topInset, setTopInset] = useState(0);
  const insets = useSafeAreaInsets();

  // With the top fade on a Q-Proof page the list sits over the page backdrop (black with a faint backglow).
  const overBackdrop = fadeTop && usesNativeMainnetWallet;
  const componentStyle = useMemo(() => {
    return StyleSheet.compose({ flex: 1, backgroundColor: overBackdrop ? 'transparent' : colors.background }, style);
  }, [colors.background, style, overBackdrop]);

  const contentStyle = useMemo(() => {
    // Calculate top padding
    const topPadding = (() => {
      // If explicit headerHeight is provided, use it
      if (headerHeight > 0) {
        return headerHeight;
      }
      // iOS safe area handling is done via ListHeaderComponent typically
      // Android screens should explicitly pass headerHeight if needed
      return 0;
    })();

    return StyleSheet.compose(
      {
        paddingBottom: insets.bottom + floatingButtonHeight,
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingTop: topPadding,
      },
      contentContainerStyle,
    );
  }, [insets, contentContainerStyle, headerHeight, floatingButtonHeight]);

  const list = (
    <FlatList
      style={componentStyle}
      // `scrollToOverflowEnabled` works around RN's keyboard handler: it re-applies the current offset via `scrollTo:`,
      // which clamps to the raw `contentInset` instead of `adjustedContentInset`, so content under a large-title header
      // jumps up by the header height when the keyboard opens. Upstream fix: https://github.com/react/react-native/pull/56189
      scrollToOverflowEnabled
      contentContainerStyle={contentStyle}
      {...otherProps}
      scrollEventThrottle={16}
      onScrollBeginDrag={event => {
        otherProps.onScrollBeginDrag?.(event);
        // At rest the offset is minus the adjusted inset, which includes native header and search bar heights.
        const resting = -event.nativeEvent.contentOffset.y;
        if (!scrolled && resting > 1 && Math.abs(resting - topInset) > 1) setTopInset(resting);
      }}
      onScroll={event => {
        otherProps.onScroll?.(event);
        if (!fadeTop) return;
        const y = event.nativeEvent.contentOffset.y + Math.max(topInset, event.nativeEvent.contentInset.top);
        if ((y > 4) !== scrolled) setScrolled(y > 4);
      }}
    />
  );
  if (!fadeTop) return list;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {overBackdrop && <QProofBackdrop glow />}
      <QProofSoftTop scrolled={scrolled} top={topInset} veilColor={colors.background}>{list}</QProofSoftTop>
    </View>
  );
};

export default SafeAreaFlatList;
