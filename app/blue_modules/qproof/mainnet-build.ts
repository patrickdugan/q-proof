import { Platform } from 'react-native';
import { getBundleId } from 'react-native-device-info';

export const isAndroidMainnetBuild = Platform.OS === 'android' && getBundleId() === 'io.qproof.bluewallet.mainnet';
export const usesNativeMainnetWallet = Platform.OS === 'ios' || isAndroidMainnetBuild;
