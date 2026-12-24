import { keyRootFromSignature, keyRootTypedData, verifyKeyRootSignatures } from '@moor/shielded';
import type { LocalAccount } from 'viem';

import { robinhood } from './chains';

/**
 * The secret behind an account's private balance on every chain, the same one moor.cash derives, so both open the same
 * balance. Whoever has these 64 bytes can spend it: store them as you would the account's private key.
 *
 * It takes an account your program holds, never a visitor's wallet. The message says to sign it only in the Moor app, and
 * a site that gets it signed can take the signer's whole private balance.
 */
export async function keyRootOf(account: LocalAccount): Promise<Uint8Array> {
  const message = keyRootTypedData(robinhood.id);
  // Twice, because a signer with random nonces would open a different, empty balance next time.
  const signatures = [
    await account.signTypedData(message),
    await account.signTypedData(message),
  ] as const;
  await verifyKeyRootSignatures({ address: account.address, chainId: robinhood.id, signatures });
  return keyRootFromSignature(signatures[0]);
}
