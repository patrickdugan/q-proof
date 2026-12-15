/**
 * Vault approved destination policy and mutually approved withdrawal-intent adapter.
 *
 * Authenticates:
 *  - Fixed vault destination allowlist and withdrawal ceiling (`qproof-vault-policy-v1`)
 *    pinned into `ContractScope.policy`.
 *  - Mutually approved withdrawal intent (`qproof-vault-withdrawal-v1`) bound into a
 *    Q-Proof lifecycle head state's `application` digest and allocation vector.
 *
 * Explicitly separates withdrawal intent approval from actual on-chain transaction
 * broadcast, covenant enforcement, or Bitcoin consensus settlement (`settlement: 'not-evaluated'`).
 */
import { canonical, hasExactKeys } from '../../canonical';
import { dualHex, utf8 } from '../../hash';
import { hexOf, safeIntInRange, stateId, validateScope } from '../range';
import { MAX_SATS, type ContractScope, type ContractState, type HistoryReplayVerdict } from '../types';
import type { AdapterVerdictBase, LifecycleBindingCheck } from './interface';

export const VAULT_POLICY_DOMAIN = 'QPROOF/VAULT-POLICY/v1\n';
export const VAULT_WITHDRAWAL_DOMAIN = 'QPROOF/VAULT-WITHDRAWAL/v1\n';
export const VAULT_MAX_DESTINATIONS = 32;
export const VAULT_DUST_FLOOR_SATS = 1000;

export interface VaultPolicyV1 {
  format: 'qproof-vault-policy-v1';
  network: string;
  vault_id: string;
  /** Strictly sorted, distinct permitted destination scripts (P2WPKH, P2WSH, or P2TR). */
  allowed_destinations: string[];
  recovery_script: string;
  max_withdrawal_sats: number;
  timelock_blocks: number;
}

export interface VaultWithdrawalIntentV1 {
  format: 'qproof-vault-withdrawal-v1';
  policy_digest: string;
  destination_script: string;
  withdrawal_sats: number;
  change_sats: number;
  fee_sats: number;
  nonce: string;
}

export type VaultWithdrawalVerdict =
  | (AdapterVerdictBase<'vault-withdrawal'> & {
      status: 'withdrawal-intent-approved';
      destination_script: string;
      withdrawal_sats: number;
      change_sats: number;
      fee_sats: number;
      policy_digest: string;
      intent_digest: string;
      lifecycle: LifecycleBindingCheck;
    })
  | (AdapterVerdictBase<'vault-withdrawal'> & {
      status: 'rejected';
      reason: string;
      lifecycle: LifecycleBindingCheck;
    });

export function isSupportedVaultScript(s: unknown): s is string {
  return (
    (hexOf(s, 68) && s.startsWith('5120')) || // P2TR
    (hexOf(s, 68) && s.startsWith('0020')) || // P2WSH
    (hexOf(s, 44) && s.startsWith('0014')) // P2WPKH
  );
}

export function isVaultPolicyValid(policy: unknown): policy is VaultPolicyV1 {
  if (
    !hasExactKeys(policy, [
      'format',
      'network',
      'vault_id',
      'allowed_destinations',
      'recovery_script',
      'max_withdrawal_sats',
      'timelock_blocks',
    ])
  ) {
    return false;
  }
  const p = policy as Record<string, unknown>;
  if (
    p.format !== 'qproof-vault-policy-v1' ||
    !hexOf(p.network, 64) ||
    !hexOf(p.vault_id, 64) ||
    !isSupportedVaultScript(p.recovery_script) ||
    !safeIntInRange(p.max_withdrawal_sats, VAULT_DUST_FLOOR_SATS, MAX_SATS) ||
    !safeIntInRange(p.timelock_blocks, 1, 65_535) ||
    !Array.isArray(p.allowed_destinations) ||
    p.allowed_destinations.length < 1 ||
    p.allowed_destinations.length > VAULT_MAX_DESTINATIONS
  ) {
    return false;
  }
  let prev = '';
  for (const dest of p.allowed_destinations) {
    if (!isSupportedVaultScript(dest) || !(dest > prev)) return false;
    prev = dest;
  }
  return true;
}

export function vaultPolicyDigest(policy: VaultPolicyV1): string {
  if (!isVaultPolicyValid(policy)) throw new Error('Invalid vault policy');
  return dualHex(utf8(VAULT_POLICY_DOMAIN + canonical(policy)));
}

export function isVaultWithdrawalIntentValid(intent: unknown): intent is VaultWithdrawalIntentV1 {
  if (
    !hasExactKeys(intent, [
      'format',
      'policy_digest',
      'destination_script',
      'withdrawal_sats',
      'change_sats',
      'fee_sats',
      'nonce',
    ])
  ) {
    return false;
  }
  const w = intent as Record<string, unknown>;
  return (
    w.format === 'qproof-vault-withdrawal-v1' &&
    hexOf(w.policy_digest, 128) &&
    isSupportedVaultScript(w.destination_script) &&
    safeIntInRange(w.withdrawal_sats, VAULT_DUST_FLOOR_SATS, MAX_SATS) &&
    safeIntInRange(w.change_sats, 0, MAX_SATS) &&
    (w.change_sats === 0 || (w.change_sats as number) >= VAULT_DUST_FLOOR_SATS) &&
    safeIntInRange(w.fee_sats, 0, MAX_SATS) &&
    hexOf(w.nonce, 64)
  );
}

export function vaultWithdrawalDigest(intent: VaultWithdrawalIntentV1): string {
  if (!isVaultWithdrawalIntentValid(intent)) throw new Error('Invalid vault withdrawal intent');
  return dualHex(utf8(VAULT_WITHDRAWAL_DOMAIN + canonical(intent)));
}

/**
 * Evaluate a vault withdrawal intent against the pinned ContractScope, vault destination policy,
 * and independently replayed Q-Proof lifecycle state.
 * Convention: `headState.alloc[0]` = withdrawal amount, `headState.alloc[1]` = vault change/remaining balance,
 * `headState.fee` = fee reserve.
 */
export function evaluateVaultWithdrawalIntent(
  scope: ContractScope,
  policy: unknown,
  intent: unknown,
  lifecycle: HistoryReplayVerdict,
  headState: ContractState,
): VaultWithdrawalVerdict {
  const recognized = lifecycle.status === 'known-batch-prefix' || lifecycle.status === 'terminal-intent';
  const baseBinding: LifecycleBindingCheck = {
    lifecycle_status: lifecycle.status,
    head_seq: recognized ? lifecycle.head.seq : null,
    head_id: recognized ? lifecycle.head.id : null,
    application_bound: false,
  };
  const reject = (reason: string): VaultWithdrawalVerdict => ({
    adapter: 'vault-withdrawal',
    status: 'rejected',
    reason,
    lifecycle: baseBinding,
    settlement: 'not-evaluated',
  });

  try {
    const validScope = validateScope(scope);
    if (!recognized) return reject('lifecycle-not-recognized');
    if (!isVaultPolicyValid(policy)) return reject('invalid-vault-policy');
    if (policy.network !== validScope.network) return reject('network-mismatch');
    const policyDigest = vaultPolicyDigest(policy);
    if (policyDigest !== validScope.policy) return reject('scope-policy-mismatch');

    if (!isVaultWithdrawalIntentValid(intent)) return reject('invalid-withdrawal-intent');
    if (intent.policy_digest !== policyDigest) return reject('intent-policy-mismatch');
    if (!policy.allowed_destinations.includes(intent.destination_script)) {
      return reject('destination-not-allowed');
    }
    if (intent.withdrawal_sats > policy.max_withdrawal_sats) {
      return reject('exceeds-max-withdrawal');
    }
    if (intent.withdrawal_sats + intent.change_sats + intent.fee_sats !== validScope.total) {
      return reject('conservation-violation');
    }

    const intentDigest = vaultWithdrawalDigest(intent);
    const headId = stateId(validScope, headState);
    if (headState.seq !== lifecycle.head.seq || headId !== lifecycle.head.id) {
      return reject('head-state-mismatch');
    }
    if (headState.application !== intentDigest) {
      return reject('application-digest-mismatch');
    }
    if (
      headState.alloc[0] !== intent.withdrawal_sats ||
      headState.alloc[1] !== intent.change_sats ||
      headState.fee !== intent.fee_sats
    ) {
      return reject('allocation-mismatch');
    }

    return {
      adapter: 'vault-withdrawal',
      status: 'withdrawal-intent-approved',
      destination_script: intent.destination_script,
      withdrawal_sats: intent.withdrawal_sats,
      change_sats: intent.change_sats,
      fee_sats: intent.fee_sats,
      policy_digest: policyDigest,
      intent_digest: intentDigest,
      lifecycle: { ...baseBinding, application_bound: true },
      settlement: 'not-evaluated',
    };
  } catch {
    return reject('verification-error');
  }
}
