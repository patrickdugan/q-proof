import React, { useState } from 'react';
import { Alert } from 'react-native';
import { SettingsListItem, SettingsSection } from './SettingsSection';
import { useStorage } from '../hooks/context/useStorage';
import { openTextFile, writeFileAndExport } from '../blue_modules/fs';
import { backupKey, backupKeyId, exportBackup, restoreBackup } from '../blue_modules/qproof/backup';
import { activeNetwork } from '../blue_modules/qproof/network';
import { readWalletKey, withWalletKey } from '../blue_modules/qproof/wallet-key';

/**
 * Settings section: export this device's Q-Proof database (receipts and custody records) as an encrypted file,
 * and restore one (backup.ts). The file opens only with the shadow key of the wallet that made it, which its
 * 24 Q-Proof recovery words restore.
 */
export const QProofBackup: React.FC = () => {
  const { wallets } = useStorage();
  const [busy, setBusy] = useState(false);

  const firstKeyedWallet = async () => {
    for (const w of wallets) {
      const id = w.getID();
      const k = await readWalletKey(id);
      if (k) return { id, key_id: k.key_id };
    }
    return null;
  };

  // The shadow keys of this device's other wallets: their records stay out of this wallet's backup.
  const otherKeyIds = async (id: string): Promise<string[]> => {
    const out: string[] = [];
    for (const w of wallets) {
      if (w.getID() === id) continue;
      const k = await readWalletKey(w.getID());
      if (k) out.push(k.key_id);
    }
    return out;
  };

  const doExport = async () => {
    setBusy(true);
    try {
      const w = await firstKeyedWallet();
      if (!w) throw new Error('Create a Q-Proof key for a wallet first');
      const key = await withWalletKey(w.id, seed => backupKey(seed, w.key_id));
      const others = await otherKeyIds(w.id);
      const text = await exportBackup(key, w.key_id, new Date().toISOString(), w.id, others);
      key.fill(0);
      const day = new Date().toISOString().slice(0, 10);
      await writeFileAndExport('qproof_backup_' + activeNetwork() + '_' + day + '.txt', text);
    } catch (e) {
      Alert.alert('Backup', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const doRestore = async () => {
    const text = await openTextFile();
    if (!text) return;
    setBusy(true);
    try {
      const { key_id } = backupKeyId(text);
      let walletId: string | null = null;
      for (const w of wallets) if ((await readWalletKey(w.getID()))?.key_id === key_id) walletId = w.getID();
      if (!walletId) throw new Error('Restore the wallet that made this backup first: its shadow key opens the file');
      const key = await withWalletKey(walletId, seed => backupKey(seed, key_id));
      const changed = await restoreBackup(text, key, key_id, walletId, await otherKeyIds(walletId));
      key.fill(0);
      Alert.alert('Backup restored', changed + ' Q-Proof records added or merged.');
    } catch (e) {
      Alert.alert('Backup', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title="Q-Proof backup">
      <SettingsListItem
        title="Export Q-Proof backup"
        subtitle="An encrypted file of your receipts and custody records. It opens only with your wallet's shadow key."
        onPress={() => void doExport()}
        isLoading={busy}
        testID="QProofBackupExport"
      />
      <SettingsListItem
        title="Restore Q-Proof backup"
        subtitle="Adds the records from a backup file to this device."
        onPress={() => void doRestore()}
        testID="QProofBackupRestore"
        bottomDivider={false}
      />
    </SettingsSection>
  );
};
