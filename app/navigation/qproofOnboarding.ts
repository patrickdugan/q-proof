import type { NavigationProp, ParamListBase } from '@react-navigation/native';

/**
 * Q-Proof onboarding, step 2. Closes the add/import wallet modal and opens the new wallet's Q-Proof key
 * screen, which lives in the detail stack inside the drawer.
 */
export function continueToQProofKey(navigation: NavigationProp<ParamListBase>, walletID: string) {
  const root = navigation.getParent<NavigationProp<ParamListBase>>();
  if (!root) return false;
  root.goBack();
  root.navigate('DrawerRoot', {
    screen: 'DetailViewStackScreensStack',
    params: { screen: 'QProofWalletKey', params: { walletID, onboarding: true } },
  });
  return true;
}
