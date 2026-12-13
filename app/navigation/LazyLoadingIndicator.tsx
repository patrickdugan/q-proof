import React from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import { qproofBackground } from '../components/qproofStyle';
import { useTheme } from '../components/themes';

export const LazyLoadingIndicator = () => {
  const { dark, colors } = useTheme();
  return (
    <View style={[styles.root, usesNativeMainnetWallet && { backgroundColor: qproofBackground(dark) }]}>
      <ActivityIndicator size="large" color={usesNativeMainnetWallet ? colors.primary : undefined} />
    </View>
  );
};

export const withLazySuspense = <P extends object>(Component: React.ComponentType<P>) => {
  const Wrapped = (props: P) => (
    <React.Suspense fallback={<LazyLoadingIndicator />}>
      <Component {...props} />
    </React.Suspense>
  );
  Wrapped.displayName = `WithLazySuspense(${Component.displayName || Component.name || 'Component'})`;
  return Wrapped;
};

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', alignItems: 'center' },
});
