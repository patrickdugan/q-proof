import { Buffer } from 'buffer';
import * as Keychain from 'react-native-keychain';
import { randomBytes } from '../../class/rng';
import { Connection, emptySnapshot, QProofClient, Snapshot } from './client';
import { validTrust, verifyReceipt } from './crypto';

interface Vault {
  version: 1;
  seed: string;
  connection: Connection;
  snapshot: Snapshot;
}
const legacyService = (walletId: string) => 'io.qproof.bluewallet.v1.' + walletId;
const service = (walletId: string, serverId: string) => 'io.qproof.bluewallet.v2.' + walletId + '.' + serverId;
const connectionService = 'io.qproof.bluewallet.connection.v1';
const profileService = (profile: 'cloud' | 'local') => 'io.qproof.bluewallet.connection.' + profile + '.v1';
const secureWrite = async (key: string, username: string, value: unknown) => {
  const ok = await Keychain.setGenericPassword(username, JSON.stringify(value), {
    service: key,
    accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  if (!ok) throw new Error('QProof state could not be saved securely');
};
export async function saveConnection(connection: Connection): Promise<void> {
  if (!validTrust(connection.trust)) throw new Error('Invalid connection');
  if (connection.profile) await secureWrite(profileService(connection.profile), 'connection', connection);
  await secureWrite(connectionService, 'connection', connection);
}
export async function loadConnection(profile?: 'cloud' | 'local'): Promise<Connection | null> {
  const saved = await Keychain.getGenericPassword({ service: profile ? profileService(profile) : connectionService });
  if (!saved) return null;
  const connection = JSON.parse(saved.password) as Connection;
  if (!validTrust(connection.trust)) throw new Error('Invalid saved connection');
  return connection;
}
const readVault = async (key: string): Promise<Vault | null> => {
  const saved = await Keychain.getGenericPassword({ service: key });
  if (!saved) return null;
  const vault = JSON.parse(saved.password) as Vault;
  if (vault.version !== 1 || !/^[a-f0-9]{64}$/.test(vault.seed) || !validTrust(vault.connection.trust))
    throw new Error('Invalid saved QProof identity');
  for (const receipt of vault.snapshot.receipts)
    if (!verifyReceipt(receipt, vault.connection.trust.public_key)) throw new Error('Saved proof is invalid');
  return vault;
};
const saveVault = async (walletId: string, vault: Vault) => {
  await secureWrite(service(walletId, vault.connection.trust.service_id), 'qproof', vault);
  if (vault.connection.profile) await secureWrite(profileService(vault.connection.profile), 'connection', vault.connection);
};

// A separate vault per wallet AND server keeps local-chain records isolated from
// cloud records. Existing v1 vaults migrate only to their original pinned server.
export async function openQProof(walletId: string, connection?: Connection): Promise<QProofClient | null> {
  let active = connection || await loadConnection();
  const legacy = await readVault(legacyService(walletId));
  if (!active) active = legacy?.connection || null;
  if (!active) return null;
  if (!validTrust(active.trust)) throw new Error('Invalid connection');
  let vault = await readVault(service(walletId, active.trust.service_id));
  if (!vault && legacy?.connection.trust.service_id === active.trust.service_id) vault = legacy;
  if (!vault) {
    const seed = await randomBytes(32);
    vault = { version: 1, seed: Buffer.from(seed).toString('hex'), connection: active, snapshot: emptySnapshot() };
    seed.fill(0);
  }
  if (vault.connection.trust.service_id !== active.trust.service_id) throw new Error('Stored server pin does not match');
  vault.connection = active;
  await saveVault(walletId, vault);
  const savedVault = vault;
  return new QProofClient(active, Buffer.from(vault.seed, 'hex'), vault.snapshot, async snapshot => {
    savedVault.snapshot = snapshot;
    await saveVault(walletId, savedVault);
  });
}

// Refreshing an existing connection cannot replace its trust identity. An
// explicit Cloud/Local selection opens another scoped vault without rewriting it.
export async function updateConnection(walletIds: string[], connection: Connection): Promise<void> {
  if (!validTrust(connection.trust)) throw new Error('Invalid replacement connection');
  const active = await loadConnection();
  if (active && active.trust.service_id !== connection.trust.service_id)
    throw new Error('The server identity changed. Select a separate local workspace instead of replacing the existing pin.');
  const vaults: Array<[string, Vault]> = [];
  for (const walletId of walletIds) {
    const legacy = await readVault(legacyService(walletId));
    const vault = await readVault(service(walletId, connection.trust.service_id)) ||
      (legacy?.connection.trust.service_id === connection.trust.service_id ? legacy : null);
    if (vault) vaults.push([walletId, vault]);
  }
  for (const [walletId, vault] of vaults) { vault.connection = connection; await saveVault(walletId, vault); }
  await saveConnection(connection);
}
