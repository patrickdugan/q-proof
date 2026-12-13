import { Easing, FadeInDown, LinearTransition, ReduceMotion, withSpring, withTiming } from 'react-native-reanimated';

export const qproofEaseOut = Easing.bezier(0.18, 0.76, 0.25, 1);

export const qproofEnter = (delay = 0, distance = 10) =>
  FadeInDown.withInitialValues({ opacity: 0, transform: [{ translateY: distance }] })
    .duration(290)
    .delay(delay)
    .easing(qproofEaseOut)
    .reduceMotion(ReduceMotion.System);

export const qproofLayout = LinearTransition.duration(275)
  .easing(qproofEaseOut)
  .reduceMotion(ReduceMotion.System);

export const qproofCompress = (scale: number) =>
  withTiming(scale, { duration: 85, easing: qproofEaseOut, reduceMotion: ReduceMotion.System });

export const qproofRelease = () =>
  withSpring(1, { stiffness: 550, damping: 27, mass: 0.66, reduceMotion: ReduceMotion.System });

export const qproofRevealQR = () => {
  'worklet';
  const timing = { duration: 295, easing: Easing.bezier(0.18, 0.76, 0.25, 1), reduceMotion: ReduceMotion.System };
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 10 }, { scale: 0.95 }] },
    animations: {
      opacity: withTiming(1, { ...timing, duration: 190 }),
      transform: [{ translateY: withTiming(0, timing) }, { scale: withTiming(1, timing) }],
    },
  };
};
