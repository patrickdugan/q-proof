import React, { useState } from 'react';
import { Alert } from 'react-native';
import { SettingsListItem, SettingsSection } from './SettingsSection';
import { activeNetwork, chooseNetwork, NETWORK_CHOICES, NETWORK_LABEL, type Network } from '../blue_modules/qproof/network';

const NOTE: Record<Network, string> = {
  signet: 'Test coins with no value. Everything works, sending included.',
  testnet4: 'Test coins with no value. Everything works, sending included.',
  mainnet: 'Real bitcoin. Committing works, without Bitcoin timestamps, and sending stays locked in this example test wallet. For real coins, use the Q-Proof app.',
};

/**
 * Settings section for the network choice (network.ts). Each network keeps its own wallets and receipts; a new
 * choice takes effect when the app next starts.
 */
export const NetworkChoice: React.FC = () => {
  const [chosen, setChosen] = useState<Network>(activeNetwork());
  const pick = async (n: Network) => {
    if (n === chosen) return;
    const changes = await chooseNetwork(n);
    setChosen(n);
    if (changes) {
      Alert.alert(
        'Restart to switch networks',
        'Close and reopen the app to use ' + NETWORK_LABEL[n] + '. Each network keeps its own wallets and receipts.',
      );
    }
  };
  return (
    <SettingsSection title="Bitcoin network">
      {NETWORK_CHOICES.map((n, i) => (
        <SettingsListItem
          key={n}
          title={NETWORK_LABEL[n] + (n === activeNetwork() ? ' (in use)' : '')}
          subtitle={NOTE[n]}
          subtitleNumberOfLines={0}
          checkmark={n === chosen}
          onPress={() => void pick(n)}
          testID={'QProofNetwork-' + n}
          bottomDivider={i < NETWORK_CHOICES.length - 1}
        />
      ))}
    </SettingsSection>
  );
};
