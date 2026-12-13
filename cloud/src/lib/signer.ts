/**
 * The service's ML-DSA-65 signing key. In AWS it never leaves KMS (key spec ML_DSA_65, algorithm
 * ML_DSA_SHAKE_256, RAW messages up to 4 KB); every Sign call is logged by CloudTrail. KMS signs with an empty
 * ML-DSA context, so domain separation is a text prefix in the message instead.
 */
import { KMSClient, GetPublicKeyCommand, SignCommand } from '@aws-sdk/client-kms';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { base64url, canonical, decode64, keyId } from '../vendor/qproof/crypto';

export const HEAD_PREFIX = 'QPROOF/REGISTRY-HEAD/v1\n';
const SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

export interface Signer {
  publicKey(): Promise<string>; // base64url DER SubjectPublicKeyInfo, as the apps store ML-DSA keys
  sign(message: Uint8Array): Promise<string>; // base64url signature
}

export const serviceId = (publicKey: string) => keyId(publicKey);

export function kmsSigner(keyId: string, client = new KMSClient({})): Signer {
  let cached: string | undefined;
  return {
    async publicKey() {
      if (cached) return cached;
      const res = await client.send(new GetPublicKeyCommand({ KeyId: keyId }));
      const der = Buffer.from(res.PublicKey ?? []);
      if (res.KeySpec !== 'ML_DSA_65' || der.length !== 1974 || !der.subarray(0, 22).equals(SPKI_PREFIX)) {
        throw new Error('Signing key is not an ML-DSA-65 key');
      }
      return (cached = base64url(der));
    },
    async sign(message) {
      if (message.length > 4096) throw new Error('Message too long for RAW signing');
      const res = await client.send(new SignCommand({ KeyId: keyId, Message: message, MessageType: 'RAW',
        SigningAlgorithm: 'ML_DSA_SHAKE_256' as any }));
      return base64url(Buffer.from(res.Signature ?? []));
    },
  };
}

/** For tests and local runs only. */
export function localSigner(seed: Uint8Array): Signer {
  const keys = ml_dsa65.keygen(seed);
  return {
    async publicKey() { return base64url(Buffer.concat([SPKI_PREFIX, keys.publicKey])); },
    async sign(message) { return base64url(ml_dsa65.sign(message, keys.secretKey, { extraEntropy: false } as any)); },
  };
}

export const headMessage = (head: unknown) => Buffer.from(HEAD_PREFIX + canonical(head), 'utf8');

export function verifyHeadSignature(head: unknown, signature: string, publicKey: string): boolean {
  try {
    const der = Buffer.from(decode64(publicKey));
    if (der.length !== 1974 || !der.subarray(0, 22).equals(SPKI_PREFIX)) return false;
    return ml_dsa65.verify(decode64(signature), headMessage(head), der.subarray(22));
  } catch {
    return false;
  }
}
