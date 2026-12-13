import { Appearance } from 'react-native';

import { usesNativeMainnetWallet } from './mainnet-build';

// Q-Proof's design is dark only. The home screen always draws dark, so screens that
// followed the system setting (unlock, transaction rows, settings) showed dark text on
// the dark glass when the phone was in light mode. Fix the whole app to dark before
// any theme is read. Imported first in index.js.
if (usesNativeMainnetWallet) {
  Appearance.setColorScheme('dark');
}
