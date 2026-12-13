import React, { useState } from 'react';
import { Pressable, type PressableProps } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { qproofCompress, qproofRelease } from './qproofMotion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Keep the hit target fixed while giving native feedback on contact and release. */
export default function QProofPressable({ style, onPressIn, onPressOut, ...props }: PressableProps) {
  const [pressed, setPressed] = useState(false);
  const scale = useSharedValue(1);
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <AnimatedPressable
      {...props}
      style={[typeof style === 'function' ? style({ pressed }) : style, motion]}
      onPressIn={event => {
        if (typeof style === 'function') setPressed(true);
        scale.value = qproofCompress(0.967);
        onPressIn?.(event);
      }}
      onPressOut={event => {
        if (typeof style === 'function') setPressed(false);
        scale.value = qproofRelease();
        onPressOut?.(event);
      }}
    />
  );
}
