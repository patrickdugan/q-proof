import React from 'react';
import { StyleSheet, View, ViewProps } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

/**
 * Quiet glass surface shared by forms, receipts and explorer panels.
 * The sheen is a native gradient so it always fills the panel: the old SVG version kept the size the
 * panel had on first layout, which left a hard line across the content once the panel grew (for example
 * when transactions loaded into the empty "Recent transactions" panel). The panel clips its own corners.
 */
export default function QProofGlassPanel({ dark, children, style, ...props }: ViewProps & { dark: boolean }) {
  return (
    <View {...props} style={[g.panel, style]}>
      {dark && (
        <LinearGradient
          pointerEvents="none"
          colors={['rgba(215,255,208,0.055)', 'rgba(202,255,183,0.012)', 'rgba(202,255,183,0)']}
          locations={[0, 0.45, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.65, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      )}
      {children}
    </View>
  );
}
const g = StyleSheet.create({ panel: { borderRadius: 22, overflow: 'hidden' } });
