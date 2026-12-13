import Clipboard from '@react-native-clipboard/clipboard';
import { encodeQR } from 'qr';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View, ViewStyle } from 'react-native';
import Animated, {
  Easing, ReduceMotion, useAnimatedProps, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSequence, withTiming,
} from 'react-native-reanimated';
import Share from 'react-native-share';
import Svg, { Circle, Defs, Image as SvgImage, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import loc from '../loc';
import { ActionIcons } from '../typings/ActionIcons';
import ToolTipMenu from './TooltipMenu';
import { Action } from './types';

type ErrorCorrectionLevel = 'H' | 'Q' | 'M' | 'L';

interface QRCodeProps {
  value: string;
  size: number;
  isLogoRendered?: boolean;
  isMenuAvailable?: boolean;
  logoSize?: number;
  foregroundColor?: string;
  qproofTheme?: boolean;
  ecl?: ErrorCorrectionLevel;
  onError?: (error?: unknown) => void;
}

const GRADIENT_ID = 'qrgrad';
const GRADIENT_STOP_1 = '#0c2550';
const GRADIENT_STOP_2 = '#1e3a8a';
const BACKGROUND = '#FFFFFF';
const LOGO_BACKGROUND = '#FFFFFF';
export const QPROOF_QR_BACKGROUND = '#c1f792';
const AnimatedMark = Animated.createAnimatedComponent(SvgImage);
const AnimatedDisc = Animated.createAnimatedComponent(Circle);
const QR_LOGO = usesNativeMainnetWallet ? require('../img/qproof-brand/mark-dark.png') : require('../img/qr-code.png');

const eclMap: Record<ErrorCorrectionLevel, 'low' | 'medium' | 'quartile' | 'high'> = {
  L: 'low',
  M: 'medium',
  Q: 'quartile',
  H: 'high',
};

const actionIcons: { [key: string]: ActionIcons } = {
  Copy: { iconValue: 'doc.on.doc' },
  Share: { iconValue: 'square.and.arrow.up' },
};

const actionKeys = { Copy: 'copy', Share: 'share' };

// Copy-as-image is iOS/macOS-only — @react-native-clipboard/clipboard's setImage
// is not implemented on Android. Android users still get text-copy via the
// dedicated CopyTextToClipboard control rendered next to the QR on every screen.
const menuActions: Action[] =
  Platform.OS === 'ios' || Platform.OS === 'macos'
    ? [
        { id: actionKeys.Copy, text: loc.transactions.details_copy, icon: actionIcons.Copy },
        { id: actionKeys.Share, text: loc.receive.details_share, icon: actionIcons.Share },
      ]
    : [{ id: actionKeys.Share, text: loc.receive.details_share, icon: actionIcons.Share }];

const roundUpToOdd = (n: number): number => {
  const rounded = Math.ceil(n);
  return rounded % 2 === 0 ? rounded + 1 : rounded;
};

const MATRIX_CACHE_MAX = 128;
const matrixCache = new Map<string, boolean[][]>();

const getCachedMatrix = (value: string, ecl: ErrorCorrectionLevel, border = 1): boolean[][] => {
  const key = `${ecl}|${border}|${value}`;
  const hit = matrixCache.get(key);
  if (hit) {
    matrixCache.delete(key);
    matrixCache.set(key, hit);
    return hit;
  }
  const m = encodeQR(value, 'raw', { ecc: eclMap[ecl], border });
  matrixCache.set(key, m);
  if (matrixCache.size > MATRIX_CACHE_MAX) {
    const first = matrixCache.keys().next().value;
    if (first !== undefined) matrixCache.delete(first);
  }
  return m;
};

type RenderPlan = {
  N: number;
  cell: number;
  dataPath: string;
  finderOrigins: Array<[number, number]>;
  logoCells: number;
  logoStart: number;
};

const PLAN_CACHE_MAX = 64;
const planCache = new Map<string, RenderPlan>();

const getCachedPlan = (value: string, ecl: ErrorCorrectionLevel, size: number, isLogoRendered: boolean, logoSize: number, border: number, rounded: boolean): RenderPlan => {
  const key = `${ecl}|${size}|${border}|${rounded}|${isLogoRendered ? 'L' + logoSize : 'NL'}|${value}`;
  const hit = planCache.get(key);
  if (hit) {
    planCache.delete(key);
    planCache.set(key, hit);
    return hit;
  }

  const matrix = getCachedMatrix(value, ecl, border);
  const N = matrix.length;
  const cell = size / N;

  let logoCells = 0;
  let logoStart = 0;
  if (isLogoRendered) {
    const desired = (logoSize + cell) / cell;
    logoCells = Math.min(roundUpToOdd(desired), N);
    logoStart = Math.floor((N - logoCells) / 2);
  }
  const logoEnd = logoStart + logoCells;

  const finderOrigins: Array<[number, number]> =
    N >= 9
      ? [
          [border, border],
          [border, N - border - 7],
          [N - border - 7, border],
        ]
      : [];
  const isInsideFinder = (r: number, c: number): boolean =>
    finderOrigins.some(([fr, fc]) => r >= fr && r < fr + 7 && c >= fc && c < fc + 7);

  const isDataCell = (r: number, c: number) => Boolean(matrix[r]?.[c]) && !isInsideFinder(r, c) &&
    !(isLogoRendered && r >= logoStart && r < logoEnd && c >= logoStart && c < logoEnd);
  let dataPath = '';
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!isDataCell(r, c)) continue;
      const x = c * cell;
      const y = r * cell;
      if (!rounded) {
        dataPath += `M${x} ${y}h${cell}v${cell}h-${cell}z`;
        continue;
      }
      const top = isDataCell(r - 1, c);
      const bottom = isDataCell(r + 1, c);
      const left = isDataCell(r, c - 1);
      const right = isDataCell(r, c + 1);
      const radius = cell * .25;
      const tl = top || left ? 0 : radius;
      const tr = top || right ? 0 : radius;
      const br = bottom || right ? 0 : radius;
      const bl = bottom || left ? 0 : radius;
      const endX = (c + 1) * cell;
      const endY = (r + 1) * cell;
      dataPath += `M${x + tl} ${y}H${endX - tr}Q${endX} ${y} ${endX} ${y + tr}` +
        `V${endY - br}Q${endX} ${endY} ${endX - br} ${endY}H${x + bl}` +
        `Q${x} ${endY} ${x} ${endY - bl}V${y + tl}Q${x} ${y} ${x + tl} ${y}Z`;
    }
  }

  const plan: RenderPlan = { N, cell, dataPath, finderOrigins, logoCells, logoStart };
  planCache.set(key, plan);
  if (planCache.size > PLAN_CACHE_MAX) {
    const first = planCache.keys().next().value;
    if (first !== undefined) planCache.delete(first);
  }
  return plan;
};

const QRCode: React.FC<QRCodeProps> = ({
  value = '',
  size,
  isLogoRendered = true,
  isMenuAvailable = true,
  logoSize = 90,
  foregroundColor,
  qproofTheme = false,
  ecl = 'H',
  onError,
}) => {
  const svgRef = useRef<Svg>(null);
  const background = qproofTheme ? QPROOF_QR_BACKGROUND : BACKGROUND;
  const ink = qproofTheme ? '#0a120c' : foregroundColor;
  const markSize = qproofTheme ? Math.min(logoSize, Math.round(size * .102)) : logoSize;
  const markScale = useSharedValue(1);
  // The in-QR mark stays hidden while the reveal overlay carries the logo into place, so the two never double up.
  const reduceMotion = useReducedMotion();
  const [revealDone, setRevealDone] = React.useState(!qproofTheme || !isLogoRendered || reduceMotion);
  useEffect(() => {
    if (!qproofTheme || !isLogoRendered || reduceMotion) return;
    setRevealDone(false);
    markScale.value = 0;
    const t = setTimeout(() => { markScale.value = 1; setRevealDone(true); }, QPROOF_REVEAL_MS);
    return () => clearTimeout(t);
  }, [isLogoRendered, markScale, qproofTheme, reduceMotion, value]);
  const animatedMark = useAnimatedProps(() => {
    // Hide with opacity: an SVG image with zero size falls back to its intrinsic size and drew a huge stray mark.
    return { x: (size - markSize) / 2, y: (size - markSize) / 2, width: markSize, height: markSize, opacity: markScale.value > 0 ? 1 : 0 };
  });

  const plan = useMemo<RenderPlan | null>(() => {
    try {
      return getCachedPlan(value, qproofTheme && isLogoRendered ? 'H' : ecl, size, isLogoRendered, qproofTheme ? size * .154 : markSize, qproofTheme ? 4 : 1, qproofTheme);
    } catch (e) {
      onError?.(e);
      return null;
    }
  }, [value, ecl, size, isLogoRendered, markSize, qproofTheme, onError]);

  const handleCopy = useCallback(() => {
    if (!svgRef.current) return;
    svgRef.current.toDataURL((data: string) => {
      if (data) Clipboard.setImage(data);
    });
  }, []);

  const handleShare = useCallback(() => {
    if (!svgRef.current) return;
    svgRef.current.toDataURL((data: string) => {
      if (!data) {
        console.warn('QRCode: toDataURL returned empty data');
        return;
      }
      const cleaned = data.replace(/(\r\n|\n|\r)/gm, '');
      Share.open({
        url: `data:image/png;base64,${cleaned}`,
        type: 'image/png',
        filename: 'qrcode',
        failOnCancel: false,
        // Workaround for Android FileProvider crash with data: URLs since react-native-share@12.1.1.
        // Accepted at runtime but missing from ShareOptions types as of 12.2.6.
        // See https://github.com/react-native-share/react-native-share/issues/1683
        // @ts-expect-error - useInternalStorage missing from ShareOptions type
        useInternalStorage: true,
      }).catch((error: Error) => console.warn('QRCode share failed:', error));
    });
  }, []);

  const onPressMenuItem = useCallback(
    (id: string) => {
      if (id === actionKeys.Copy) handleCopy();
      else if (id === actionKeys.Share) handleShare();
    },
    [handleCopy, handleShare],
  );

  const stylesHook = StyleSheet.create({
    placeholder: { width: size, height: size, backgroundColor: background },
  });

  const qrButtonStyle: ViewStyle = {
    width: size,
    height: size,
    justifyContent: 'center',
    alignItems: 'center',
  };

  const renderQR = useMemo(() => {
    if (!plan) return null;
    const { cell, dataPath, finderOrigins, logoCells, logoStart } = plan;
    const gradFill = `url(#${GRADIENT_ID})`;

    const finderShapes: React.ReactElement[] = [];
    finderOrigins.forEach(([fr, fc], i) => {
      const x = fc * cell;
      const y = fr * cell;
      finderShapes.push(
        <Rect key={`finder-frame-${i}`} testID="qr-finder-frame" x={x} y={y} width={7 * cell} height={7 * cell} rx={qproofTheme ? 1.15 * cell : 0} fill={gradFill} />,
        <Rect
          key={`finder-hole-${i}`}
          testID="qr-finder-hole"
          x={x + cell}
          y={y + cell}
          width={5 * cell}
          height={5 * cell}
          rx={qproofTheme ? .62 * cell : 0}
          fill={background}
        />,
        <Rect
          key={`finder-dot-${i}`}
          testID="qr-finder-dot"
          x={x + 2 * cell}
          y={y + 2 * cell}
          width={3 * cell}
          height={3 * cell}
          rx={qproofTheme ? .76 * cell : 0}
          fill={gradFill}
        />,
      );
    });

    const backdropX = logoStart * cell;
    const backdropY = logoStart * cell;
    const backdropSize = logoCells * cell;
    const logoCenter = size / 2;

    return (
      <Svg ref={svgRef} testID="BitcoinAddressQRCode" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Defs>
          <LinearGradient id={GRADIENT_ID} gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={size} y2={size}>
            <Stop offset="0" stopColor={ink ?? GRADIENT_STOP_1} />
            <Stop offset="1" stopColor={ink ?? GRADIENT_STOP_2} />
          </LinearGradient>
        </Defs>
        <Rect testID="qr-background" x={0} y={0} width={size} height={size} fill={background} />
        {dataPath ? <Path testID="qr-cells-path" d={dataPath} fill={gradFill} /> : null}
        {finderShapes}
        {isLogoRendered && logoCells > 0 && (
          <>
            <Rect testID="qr-logo-backdrop" x={backdropX} y={backdropY} width={backdropSize} height={backdropSize} fill={qproofTheme ? background : LOGO_BACKGROUND} />
            {qproofTheme && revealDone && <Rect x={logoCenter - markSize * .64} y={logoCenter - markSize * .64} width={markSize * 1.28} height={markSize * 1.28} rx={markSize * .64} fill="#10241a" />}
            <AnimatedMark
              testID="qr-logo-image"
              href={QR_LOGO}
              animatedProps={qproofTheme ? animatedMark : undefined}
              x={logoCenter - markSize / 2}
              y={logoCenter - markSize / 2}
              width={markSize}
              height={markSize}
              preserveAspectRatio="xMidYMid meet"
            />
          </>
        )}
      </Svg>
    );
  }, [plan, size, isLogoRendered, markSize, ink, background, qproofTheme, animatedMark, revealDone]);

  const qr = renderQR ?? <View testID="qr-placeholder" style={stylesHook.placeholder} />;
  const content = qproofTheme && isLogoRendered && !revealDone && plan ? (
    <View style={{ width: size, height: size }}>
      {qr}
      <QProofQRReveal size={size} markSize={markSize} runKey={value} />
    </View>
  ) : qr;

  return (
    <View
      style={styles.container}
      accessibilityIgnoresInvertColors
      importantForAccessibility="no-hide-descendants"
      accessibilityRole="image"
      accessibilityLabel={loc.receive.qrcode_for_the_address}
    >
      {isMenuAvailable ? (
        <ToolTipMenu
          actions={menuActions}
          onPressMenuItem={onPressMenuItem}
          shouldOpenOnLongPress
          isButton
          enableAndroidRipple={false}
          buttonStyle={qrButtonStyle}
        >
          {content}
        </ToolTipMenu>
      ) : (
        content
      )}
    </View>
  );
};

export default QRCode;

const QPROOF_REVEAL_GRID = 9;
const QPROOF_REVEAL_MS = 1150;

/** Modules dissolve outward from the centre while the mark drops from large into its slot, then settles with a small sway. */
const QProofQRReveal: React.FC<{ size: number; markSize: number; runKey: string }> = ({ size, markSize, runKey }) => {
  const g = QPROOF_REVEAL_GRID;
  const tile = size / g;
  const mid = (g - 1) / 2;
  const maxDistance = Math.hypot(mid, mid);
  // One progress value drives the badge (dark disc + mark) so they always move together and the
  // logo never sits light-on-light. Every curve is timed to finish well before the hand-off to the
  // static QR, so nothing jumps when the overlay is removed.
  const scale = useSharedValue(1.9);
  const sway = useSharedValue(0);
  const appear = useSharedValue(0);
  useEffect(() => {
    const motion = { reduceMotion: ReduceMotion.System };
    scale.value = 1.9; sway.value = 0; appear.value = 0;
    appear.value = withTiming(1, { duration: 180, easing: Easing.out(Easing.quad), ...motion });
    scale.value = withDelay(120, withTiming(1, { duration: 620, easing: Easing.bezier(0.34, 1.36, 0.64, 1), ...motion }));
    sway.value = withDelay(180, withSequence(
      withTiming(-1, { duration: 200, easing: Easing.out(Easing.quad), ...motion }),
      withTiming(0.55, { duration: 220, easing: Easing.inOut(Easing.quad), ...motion }),
      withTiming(0, { duration: 240, easing: Easing.inOut(Easing.quad), ...motion }),
    ));
  }, [runKey, scale, sway, appear]);
  const center = size / 2;
  const markProps = useAnimatedProps(() => {
    const w = markSize * scale.value;
    const dx = sway.value * markSize * 0.12;
    const dy = -Math.abs(sway.value) * markSize * 0.06;
    return { x: center - w / 2 + dx, y: center - w / 2 + dy, width: w, height: w, opacity: appear.value };
  });
  const discProps = useAnimatedProps(() => ({ r: markSize * 0.64 * scale.value, opacity: appear.value }));
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {Array.from({ length: g * g }, (_, i) => {
        const r = Math.floor(i / g), c = i % g;
        // A little jitter keeps the radial wave from looking like a grid.
        const jitter = ((r * 7 + c * 13) % 5) * 14;
        const delay = 60 + (Math.hypot(r - mid, c - mid) / maxDistance) * 520 + jitter;
        return <QProofRevealTile key={`${runKey}-${i}`} left={c * tile} top={r * tile} size={Math.ceil(tile) + 1} delay={delay} runKey={runKey} />;
      })}
      <Svg style={StyleSheet.absoluteFill} width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <AnimatedDisc cx={center} cy={center} fill="#10241a" animatedProps={discProps} />
        <AnimatedMark href={QR_LOGO} preserveAspectRatio="xMidYMid meet" animatedProps={markProps} />
      </Svg>
    </View>
  );
};

const QProofRevealTile: React.FC<{ left: number; top: number; size: number; delay: number; runKey: string }> = ({ left, top, size, delay, runKey }) => {
  const cover = useSharedValue(1);
  useEffect(() => {
    cover.value = 1;
    cover.value = withDelay(delay, withTiming(0, { duration: 260, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }));
  }, [runKey, delay, cover]);
  // Opacity only: shrinking tiles opened hard-edged gaps between them mid-reveal.
  const style = useAnimatedStyle(() => ({ opacity: cover.value }));
  return <Animated.View style={[styles.revealTile, { left, top, width: size, height: size }, style]} />;
};

const styles = StyleSheet.create({
  container: { alignItems: 'center', justifyContent: 'center' },
  revealTile: { position: 'absolute', backgroundColor: QPROOF_QR_BACKGROUND },
});
