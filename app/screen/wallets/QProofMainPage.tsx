import React, { useId, useRef, useEffect } from "react";
import {
  Animated,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Reanimated, { useReducedMotion } from "react-native-reanimated";
import Svg, {
  Defs,
  Image as SvgImage,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import QProofTransferIcon from "./QProofTransferIcon";
import { qproofStyle, qproofLayoutStyles } from '../../components/qproofStyle';
import Pressable from "./QProofPressable";
import { qproofEnter } from "./qproofMotion";
import QProofGlow, { QPROOF_GLOW_WIDTH } from "../../components/QProofGlow";
import QProofLiquidGlass from "../../components/QProofLiquidGlass";
import { networkLabel } from "../../blue_modules/qproof/network";

/** The card names the network the app is on (signet by default), not the build. */
import { getWalletColor, type QProofWalletColor } from "../../components/qproofWalletColor";

export const HOME_GREEN = qproofStyle.surface.accent;
type Wallet = {
  id: string;
  label: string;
  balance: string;
  registered?: boolean;
  connected: boolean;
  canReceive?: boolean;
  canSend?: boolean;
  color?: QProofWalletColor;
};
type Props = {
  wallets: Wallet[];
  network?: "mainnet";
  selectedId?: string;
  transactions: React.ReactNode;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onReceive: (id: string) => void;
  onSend: (id: string) => void;
  onAdd: () => void;
  renderBrand: () => React.ReactNode;
};
const ratio = 85.6 / 53.98;
const lightingHeight = Math.round(2048 / ratio);
const PICKER_STEP = 27;
const PICKER_TARGET_HEIGHT = 44;
const PICKER_PILL = 18;

// Four equal, concentric elliptical Gaussian-blurred orbs: 32 / 64 / 128 / 256 px,
// opacity 60 / 68.33 / 76.67 / 85 percent. See img/qproof-lighting/render_orbs.py.
// The source field and its falloff follow the standard card aspect ratio.
// Precomposed once for smooth native scrolling, with one shared optical centre.
// Translucent card material above it lets the same continuous light pass beneath the face.
export const QProofHomeLighting = ({
  top,
  intensity = 1,
}: {
  top: number;
  intensity?: number;
}) => {
  const { width: screenWidth } = useWindowDimensions();
  const illumination = useRef(new Animated.Value(intensity)).current;
  useEffect(() => {
    Animated.timing(illumination, {
      toValue: intensity,
      duration: 300,
      useNativeDriver: true,
    }).start();
  }, [illumination, intensity]);
  const cardHeight = Math.min(screenWidth - 48, 420) / ratio;
  const position = {
    left: screenWidth / 2 - 1024,
    top: top + 34 + cardHeight / 2 - lightingHeight / 2,
  };
  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      style={[v.scene, position, { opacity: illumination }]}
    >
      <Image
        source={require("../../img/qproof-lighting/card-orbs.png")}
        style={StyleSheet.absoluteFill}
        resizeMode="contain"
        accessible={false}
      />
    </Animated.View>
  );
};

const CARD_MATERIAL_W = 354;
const CARD_MATERIAL_H = 223;

/**
 * Card glass, drawn at the container's real size. It used to be one fixed 354×223 drawing stretched
 * to fit, which bent the rounded rim on wider or shorter cards (Wallet details, Send, Confirm) so the
 * corners showed a broken arc. Now the rim follows the true corner radius on every card.
 */
export const QProofCardMaterial = ({ color, radius = qproofStyle.radius.card }: { color?: QProofWalletColor; radius?: number } = {}) => {
  const id = "emerald-material-" + useId().replace(/:/g, "");
  const [size, setSize] = React.useState<{ w: number; h: number } | null>(null);
  const w = size?.w ?? CARD_MATERIAL_W;
  const h = size?.h ?? CARD_MATERIAL_H;
  // The baked inner-edge light only fits cards with the wallet-card proportions.
  const cardShaped = Math.abs(w / h - CARD_MATERIAL_W / CARD_MATERIAL_H) < 0.12;
  return (
    <View
      pointerEvents="none"
      accessible={false}
      style={StyleSheet.absoluteFill}
      onLayout={e => {
        const { width, height } = e.nativeEvent.layout;
        if (!size || Math.abs(size.w - width) > 0.5 || Math.abs(size.h - height) > 0.5) setSize({ w: width, h: height });
      }}
    >
      {size && (
      <Svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={color?.glow ?? "#286a38"} stopOpacity={color ? 0.36 : 0.5} />
            <Stop offset="0.46" stopColor={color?.surface ?? "#174c29"} stopOpacity="0.66" />
            <Stop offset="1" stopColor={color?.surface ?? "#0a2818"} stopOpacity="0.78" />
          </LinearGradient>
          <RadialGradient
            id={id + "-sheen"}
            cx={w / 2}
            cy={-50}
            rx={Math.max(290, w * 0.82)}
            ry={235}
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor={color?.accent ?? "#c9ffb1"} stopOpacity="0.18" />
            <Stop offset="1" stopColor={color?.accent ?? "#c9ffb1"} stopOpacity="0" />
          </RadialGradient>
          <LinearGradient id={id + "-glass-edge"} x1="0" y1="0" x2="0.85" y2="1">
            <Stop offset="0" stopColor="#efffe8" stopOpacity="0.3" />
            <Stop offset="0.35" stopColor={color?.accent ?? "#caffb3"} stopOpacity="0.14" />
            <Stop offset="0.7" stopColor={color?.glow ?? "#8fff53"} stopOpacity="0.06" />
            <Stop offset="1" stopColor={color?.accent ?? "#a7ff82"} stopOpacity="0.15" />
          </LinearGradient>
          <LinearGradient id={id + "-edge-depth"} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#071b10" stopOpacity="0" />
            <Stop offset="1" stopColor="#071b10" stopOpacity="0.24" />
          </LinearGradient>
        </Defs>
        <Rect width={w} height={h} fill={"url(#" + id + ")"} />
        <Rect width={w} height={h} fill={"url(#" + id + "-sheen)"} />
        {cardShaped && (
          <SvgImage
            href={require("../../img/qproof-lighting/glass-inner-edge.png")}
            x="0"
            y="0"
            width={w}
            height={h}
            preserveAspectRatio="none"
          />
        )}
        <Rect
          x={1.25}
          y={1.25}
          width={w - 2.5}
          height={h - 2.5}
          rx={Math.max(0, radius - 1.25)}
          fill="none"
          stroke={"url(#" + id + "-edge-depth)"}
          strokeWidth={0.6}
        />
        <Rect
          x={0.5}
          y={0.5}
          width={w - 1}
          height={h - 1}
          rx={Math.max(0, radius - 0.5)}
          fill="none"
          stroke={"url(#" + id + "-glass-edge)"}
          strokeWidth={0.75}
        />
      </Svg>
      )}
    </View>
  );
};

export default function QProofMainPage(props: Props) {
  const { width: screenWidth } = useWindowDimensions();
  const width = Math.min(screenWidth - 48, 420);
  const height = width / ratio;
  const pickerStep = Math.min(PICKER_STEP, (screenWidth - 32) / Math.max(1, props.wallets.length));
  const inset = (screenWidth - width) / 2;
  const carousel = useRef<ScrollView>(null);
  const scroll = useRef(new Animated.Value(0)).current;
  const reduceMotion = useReducedMotion();
  const focused = Math.max(
    0,
    props.wallets.findIndex((w) => w.id === props.selectedId),
  );
  const wallet = props.wallets[focused];
  const initialOffset = useRef({ x: focused * (width + 20), y: 0 }).current;
  useEffect(() => {
    scroll.setValue(initialOffset.x);
  }, [scroll, initialOffset]);
  const isMainnet = props.network === "mainnet";
  const sendDisabled = isMainnet
    ? !wallet?.canSend
    : !wallet?.connected ||
      !wallet?.registered ||
      !(Number(wallet?.balance) > 0);
  const carouselInsets = {
    paddingHorizontal: inset,
    gap: 20,
    paddingTop: 34,
    paddingBottom: 46,
  };
  const cardStride = width + carouselInsets.gap;
  const last = Math.max(1, props.wallets.length - 1);
  const indicatorInput: number[] = [];
  const indicatorWidth: number[] = [];
  for (let index = 0; index <= last; index++) {
    indicatorInput.push(index * (width + 20));
    indicatorWidth.push(1);
    if (index < last) {
      indicatorInput.push((index + 0.5) * (width + 20));
      indicatorWidth.push(1.48);
    }
  }
  const indicatorX = scroll.interpolate({
    inputRange: [0, last * (width + 20)],
    outputRange: [0, last * pickerStep],
    extrapolate: "clamp",
  });
  const indicatorScale = scroll.interpolate({
    inputRange: indicatorInput,
    outputRange: indicatorWidth,
    extrapolate: "clamp",
  });
  const sendOpacity = { opacity: sendDisabled ? 0.4 : 1 };
  const activeColor = wallet?.color ?? getWalletColor();
  // Clamp first: iOS rubber-band overscroll drives the offset past the ends, and colour interpolation
  // on the native driver extrapolates there, which flashed the buttons red past the first card.
  const clampedScroll = scroll.interpolate({
    inputRange: [0, Math.max(1, (props.wallets.length - 1) * (width + 20))],
    outputRange: [0, Math.max(1, (props.wallets.length - 1) * (width + 20))],
    extrapolate: "clamp",
  });
  const paletteAtScroll = (property: 'accent' | 'surface' | 'glow') => {
    if (reduceMotion || props.wallets.length < 2) return activeColor[property];
    return clampedScroll.interpolate({
      inputRange: props.wallets.map((_, index) => index * (width + 20)),
      outputRange: props.wallets.map(item => (item.color ?? getWalletColor())[property]),
      extrapolate: "clamp",
    });
  };
  const accent = paletteAtScroll('accent');
  const secondary = isMainnet ? paletteAtScroll('surface') : "#202520";
  const select = (index: number) => {
    props.onSelect(props.wallets[index].id);
    if (reduceMotion) scroll.setValue(index * (width + 20));
    carousel.current?.scrollTo({
      x: index * (width + 20),
      animated: !reduceMotion,
    });
  };
  return (
    <>
      <View style={[v.stage, { height: height + 80 }]}>
        {isMainnet && props.wallets.map((item, index) => {
          const center = index * cardStride;
          const opacity = scroll.interpolate({
            inputRange: [center - cardStride, center, center + cardStride],
            outputRange: [0, 1, 0],
            extrapolate: "clamp",
          });
          return (
            <Animated.View key={item.id} pointerEvents="none" style={[
              StyleSheet.absoluteFill,
              { opacity, transform: [{ translateX: Animated.subtract(center, scroll) }] },
            ]}>
              <QProofGlow width={QPROOF_GLOW_WIDTH} centerY={carouselInsets.paddingTop + height / 2} color={item.color?.glow} />
            </Animated.View>
          );
        })}
        <Animated.ScrollView
          ref={carousel}
          horizontal
          snapToInterval={width + 20}
          decelerationRate="fast"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={carouselInsets}
          contentOffset={initialOffset}
          // contentOffset is iOS only: on Android, jump to the selected card once the carousel has a size.
          onLayout={Platform.OS === 'android' && initialOffset.x ? () => carousel.current?.scrollTo({ x: initialOffset.x, animated: false }) : undefined}
          // No Android stretch overscroll on the cards; iOS bounces instead.
          overScrollMode="never"
          // A slow drag on Android can end without a fling, so no momentum event: snap and select here instead.
          onScrollEndDrag={Platform.OS === 'android' ? (e) => {
            const v = e.nativeEvent.velocity?.x ?? 0;
            if (Math.abs(v) > 0.05) return;
            const index = Math.min(props.wallets.length - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / (width + 20))));
            carousel.current?.scrollTo({ x: index * (width + 20), animated: !reduceMotion });
            if (props.wallets[index]) props.onSelect(props.wallets[index].id);
          } : undefined}
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { x: scroll } } }],
            { useNativeDriver: true },
          )}
          scrollEventThrottle={16}
          onMomentumScrollEnd={(e) => {
            const index = Math.min(
              props.wallets.length - 1,
              Math.max(
                0,
                Math.round(e.nativeEvent.contentOffset.x / (width + 20)),
              ),
            );
            if (props.wallets[index]) props.onSelect(props.wallets[index].id);
          }}
        >
          {props.wallets.map((w, index) => {
            const step = width + 20;
            const inputRange = [
              index * step - step,
              index * step,
              index * step + step,
            ];
            const scale = scroll.interpolate({
              inputRange,
              outputRange: [0.917, 1, 0.917],
              extrapolate: "clamp",
            });
            const opacity = scroll.interpolate({
              inputRange,
              outputRange: [0.64, 1, 0.64],
              extrapolate: "clamp",
            });
            const translateY = scroll.interpolate({
              inputRange,
              outputRange: [7, 0, 7],
              extrapolate: "clamp",
            });
            return (
              <Animated.View
                key={w.id}
                style={
                  reduceMotion ? undefined : { opacity, transform: [{ translateY }, { scale }] }
                }
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={w.label}
                  accessibilityHint="Long press for wallet settings"
                  onPress={() => index !== focused && select(index)}
                  onLongPress={() => props.onOpen(w.id)}
                  delayLongPress={380}
                  style={[v.walletCard, { width, height }]}
                >
                  <QProofCardMaterial color={isMainnet ? w.color : undefined} />
                  <Text style={v.walletName} numberOfLines={1}>
                    {w.label}
                  </Text>
                  <View>
                    <Text style={v.balanceCaption}>
                      {w.connected
                        ? "Available balance"
                        : isMainnet
                          ? "Last synced balance"
                          : "Last verified balance"}
                    </Text>
                    <View style={v.balanceLine}>
                      <Text
                        style={v.balance}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.65}
                      >
                        {w.balance}
                      </Text>
                      <Text style={v.balanceUnit}>
                        {isMainnet ? "BTC" : "tBTC"}
                      </Text>
                    </View>
                  </View>
                  <View style={v.cardFooter}>
                    {isMainnet || w.registered ? (
                      props.renderBrand()
                    ) : (
                      <Text style={v.network}>Bitcoin</Text>
                    )}
                    <Text style={v.network}>
                      {isMainnet ? networkLabel() : "Regtest"}
                    </Text>
                  </View>
                </Pressable>
              </Animated.View>
            );
          })}
          {!props.wallets.length && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add Wallet"
              onPress={props.onAdd}
              style={[v.walletCard, { width, height }]}
            >
              {isMainnet && <QProofCardMaterial />}
              <Text style={v.walletName}>Add a wallet</Text>
              {isMainnet && <Text style={v.network}>{networkLabel()}</Text>}
            </Pressable>
          )}
        </Animated.ScrollView>
      </View>
      {props.wallets.length > 1 && (
        <View style={v.walletPicker}>
          <View style={v.pickerTrack}>
            {props.wallets.map((w, index) => (
              <Pressable
                key={w.id}
                accessibilityRole="button"
                accessibilityLabel={"Select " + w.label}
                accessibilityState={{ selected: focused === index }}
                onPress={() => select(index)}
                style={[v.pickerTarget, { width: pickerStep }]}
              >
                <View style={v.pickerDot} />
              </Pressable>
            ))}
            <Animated.View
              pointerEvents="none"
              accessible={false}
              style={[
                v.pickerPill,
                {
                  left: (pickerStep - PICKER_PILL) / 2,
                  backgroundColor: accent,
                  transform: [
                    { translateX: reduceMotion ? focused * pickerStep : indicatorX },
                    { scaleX: reduceMotion ? 1 : indicatorScale },
                  ],
                },
              ]}
            />
          </View>
        </View>
      )}
      {wallet && (
        <Reanimated.View entering={qproofEnter(45, 7)} style={v.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Receive into " + wallet.label}
            onPress={() => props.onReceive(wallet.id)}
            disabled={isMainnet && !wallet.canReceive}
            style={[
              v.secondaryAction,
              isMainnet && !wallet.canReceive && v.disabledAction,
            ]}
          >
            <Animated.View pointerEvents="none" style={[v.actionFill, { backgroundColor: secondary, opacity: 0.82 }]} />
            {isMainnet && <QProofLiquidGlass radius={qproofStyle.size.action / 2} strength={0.55} />}
            <QProofTransferIcon sent={false} color="#eef1ed" size={qproofStyle.size.actionIcon} />
            <Text style={v.secondaryActionText}>Receive</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Send from " + wallet.label}
            accessibilityState={{ disabled: sendDisabled }}
            disabled={sendDisabled}
            onPress={() => props.onSend(wallet.id)}
            style={[v.primaryAction, isMainnet && v.primaryGlow, sendOpacity, isMainnet && { shadowColor: activeColor.glow }]}
          >
            <Animated.View pointerEvents="none" style={[v.actionFill, { backgroundColor: accent, opacity: isMainnet ? 0.9 : 1 }]} />
            {isMainnet && <QProofLiquidGlass radius={qproofStyle.size.action / 2} />}
            <QProofTransferIcon sent color="#18210e" size={qproofStyle.size.actionIcon} />
            <Text style={v.primaryActionText}>Send</Text>
          </Pressable>
        </Reanimated.View>
      )}
      <View style={v.activity}>
        <Text style={v.activityTitle}>Recent transactions</Text>
        {props.transactions}
      </View>
    </>
  );
}
const v = StyleSheet.create({
  stage: { marginHorizontal: -20, position: "relative" },
  scene: { position: "absolute", width: 2048, height: lightingHeight },
  walletCard: {
    borderRadius: qproofStyle.radius.card,
    padding: 24,
    justifyContent: "space-between",
    overflow: "hidden",
    backgroundColor: "transparent",
  },
  walletName: {
    color: "#f1f3ee",
    fontSize: 16,
    fontWeight: "500",
    letterSpacing: -0.2,
  },
  balanceCaption: { color: "#d3e8d5", fontSize: 12, marginBottom: 6 },
  balanceLine: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  balance: {
    color: "#f5f7f1",
    fontSize: 39,
    fontWeight: "500",
    letterSpacing: -1.5,
    flexShrink: 1,
    fontVariant: ["tabular-nums"],
  },
  balanceUnit: { color: "#d3e8d5", fontSize: 13 },
  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  network: { color: "#d3ebd7", fontSize: 11 },
  walletPicker: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: -19,
    marginBottom: 7,
  },
  pickerTrack: { flexDirection: "row", alignItems: "center" },
  pickerTarget: {
    height: PICKER_TARGET_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
  pickerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#515951",
  },
  pickerPill: {
    position: "absolute",
    top: (PICKER_TARGET_HEIGHT - 6) / 2,
    width: PICKER_PILL,
    height: 6,
    borderRadius: 3,
    backgroundColor: HOME_GREEN,
  },
  actions: {
    flexDirection: "row",
    gap: 12,
    marginHorizontal: 4,
    marginBottom: 32,
  },
  secondaryAction: {
    flex: 1,
    ...qproofLayoutStyles.action,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "transparent",
  },
  primaryAction: {
    flex: 1,
    ...qproofLayoutStyles.action,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: HOME_GREEN,
  },
  primaryGlow: { backgroundColor: "transparent", shadowOpacity: 0.45, shadowRadius: 18, shadowOffset: { width: 0, height: 4 } },
  disabledAction: { opacity: 0.4 },
  actionFill: { ...StyleSheet.absoluteFill, borderRadius: qproofStyle.radius.pill },
  secondaryActionText: { color: "#eef1ed", fontSize: qproofStyle.type.action, fontWeight: "600" },
  primaryActionText: { color: "#18210e", fontSize: qproofStyle.type.action, fontWeight: "600" },
  activity: { paddingHorizontal: 4 },
  activityTitle: {
    color: "#f1f3ee",
    fontSize: 20,
    fontWeight: "500",
    letterSpacing: -0.4,
    marginBottom: 10,
  },
});
