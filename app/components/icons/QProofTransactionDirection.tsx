import React from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { useTheme } from "../themes";

export default function QProofTransactionDirection({
  direction,
}: {
  direction: "pending" | "sent" | "received";
}) {
  const { dark } = useTheme();
  const color =
    direction === "sent"
      ? dark
        ? "#ff604f"
        : "#a92118"
      : dark
        ? "#32d5c6"
        : "#006e66";
  return (
    <View
      style={[styles.circle, { backgroundColor: dark ? "#343938" : "#e5ece9" }]}
      accessible={false}
    >
      <Svg width={19} height={19} viewBox="0 0 24 24">
        {direction === "pending" ? (
          [5, 12, 19].map((x) => (
            <Circle
              key={x}
              cx={x}
              cy={12}
              r={2.2}
              fill={dark ? "#fafbfa" : "#2c3b35"}
            />
          ))
        ) : (
          <Path
            d={
              direction === "sent"
                ? "M5 19 19 5M8 5h11v11"
                : "m5 5 14 14m0-11v11H8"
            }
            stroke={color}
            fill="none"
            strokeWidth={2.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
});
