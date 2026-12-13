import React, { useMemo, useState, forwardRef } from 'react';
import { StyleSheet, ScrollView, ScrollViewProps, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import { qproofBackground } from './qproofStyle';
import { useTheme } from './themes';
import QProofBackdrop from './QProofBackdrop';
import { QProofSoftTop } from './QProofScrollFade';

interface SafeAreaScrollViewProps extends ScrollViewProps {
  floatingButtonHeight?: number;
  headerHeight?: number; // Additional header height to account for (e.g., when headerTransparent is true)
  disableDefaultTopPadding?: boolean;
}

const SafeAreaScrollView = forwardRef<ScrollView, SafeAreaScrollViewProps>((props, ref) => {
  const {
    style,
    contentContainerStyle,
    floatingButtonHeight = 0,
    headerHeight = 0,
    disableDefaultTopPadding = false,
    ...otherProps
  } = props;
  const { colors, dark } = useTheme();
  const insets = useSafeAreaInsets();

  // Screens that set no background of their own get the black page with its faint green backglow.
  // Screens that paint their own backdrop pass a background (usually transparent) and are left alone.
  const ownBackdrop = usesNativeMainnetWallet && dark && StyleSheet.flatten(style)?.backgroundColor === undefined;
  const componentStyle = useMemo(() => {
    return StyleSheet.compose({ flex: 1, backgroundColor: ownBackdrop ? 'transparent' : usesNativeMainnetWallet ? (qproofBackground(dark)) : colors.background }, style);
  }, [colors.background, dark, style, ownBackdrop]);

  const contentStyle = useMemo(() => {
    // Calculate base inset paddings with proper typing
    const basePadding: {
      paddingBottom: number;
      paddingTop: number;
      paddingLeft?: number;
      paddingRight?: number;
    } = {
      paddingBottom: insets.bottom + floatingButtonHeight, // Add extra padding for the floating button
      paddingTop: (() => {
        // If explicit headerHeight is provided, use it
        if (headerHeight > 0) {
          return headerHeight;
        }
        if (disableDefaultTopPadding) {
          return 0;
        }
        // Preserve legacy behavior for existing screens
        return insets.top > 0 ? 5 : 0;
      })(),
    };

    // Only add horizontal paddings if they aren't explicitly defined in contentContainerStyle
    if (!StyleSheet.flatten(contentContainerStyle)?.paddingHorizontal && !StyleSheet.flatten(contentContainerStyle)?.paddingLeft) {
      basePadding.paddingLeft = insets.left;
    }

    if (!StyleSheet.flatten(contentContainerStyle)?.paddingHorizontal && !StyleSheet.flatten(contentContainerStyle)?.paddingRight) {
      basePadding.paddingRight = insets.right;
    }

    // Now compose with contentContainerStyle to ensure passed styles override defaults
    return StyleSheet.compose(basePadding, contentContainerStyle);
  }, [insets, contentContainerStyle, floatingButtonHeight, headerHeight, disableDefaultTopPadding]);

  const [scrolled, setScrolled] = useState(false);
  // How far the scroll view reaches under a native header: at rest the offset is minus the adjusted inset.
  const [topInset, setTopInset] = useState(0);
  const scroll = (
    <ScrollView
      ref={ref}
      style={componentStyle}
      // `automaticallyAdjustKeyboardInsets` is opt-in: RN's keyboard handler also fires for screens below the
      // stack top and clamps their offset (RCTScrollViewComponentView `_keyboardWillChangeFrame` / `scrollTo:`),
      // scrolling the previous screen. Screens with text inputs pass the prop explicitly.
      // `scrollToOverflowEnabled` works around the same handler for screens that do opt in: it re-applies the current
      // offset via `scrollTo:`, which clamps to the raw `contentInset` instead of `adjustedContentInset`, so content under
      // a large-title header jumps up by the header height when the keyboard opens.
      // Upstream fix: https://github.com/react/react-native/pull/56189
      contentInsetAdjustmentBehavior="automatic"
      scrollToOverflowEnabled
      automaticallyAdjustsScrollIndicatorInsets
      contentContainerStyle={contentStyle}
      scrollEventThrottle={16}
      {...otherProps}
      onScrollBeginDrag={event => {
        otherProps.onScrollBeginDrag?.(event);
        const resting = -event.nativeEvent.contentOffset.y;
        if (!scrolled && resting > 1 && Math.abs(resting - topInset) > 1) setTopInset(resting);
      }}
      onScroll={event => {
        otherProps.onScroll?.(event);
        if (!usesNativeMainnetWallet) return;
        const { contentOffset, contentInset } = event.nativeEvent;
        const y = contentOffset.y + Math.max(topInset, contentInset.top, -contentOffset.y > 1 && !scrolled ? -contentOffset.y : 0);
        if ((y > 2) !== scrolled) setScrolled(y > 2);
      }}
    />
  );
  const soft = usesNativeMainnetWallet ? <QProofSoftTop scrolled={scrolled} top={topInset} veilColor={qproofBackground(dark)}>{scroll}</QProofSoftTop> : scroll;
  if (!ownBackdrop) return soft;
  return (
    <View style={styles.shell}>
      <QProofBackdrop glow />
      {soft}
    </View>
  );
});

const styles = StyleSheet.create({ shell: { flex: 1 } });

export default SafeAreaScrollView;
