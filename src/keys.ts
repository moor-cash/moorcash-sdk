import { KEY_ROOT_MESSAGE, keyRootFromSignature, verifyKeyRootSignature } from '@moor/shielded';
import type { LocalAccount } from 'viem';

/**
 * The secret behind an account's private balance on every chain, the same one moor.cash derives, so both open the same
 * balance. Whoever has these 64 bytes can spend it: store them as you would the account's private key.
 *
 * It takes an account your program holds, never a visitor's wallet. The message says to sign it only in the Moor app, and
 * a site that gets it signed can take the signer's whole private balance.
 */
export async function keyRootOf(account: LocalAccount): Promise<Uint8Array> {
  const sign = () => account.signMessage({ message: KEY_ROOT_MESSAGE });
  const signature = await sign();
  await verifyKeyRootSignature({ address: account.address, signature });
  const root = keyRootFromSignature(signature);
  // Twice, because a signer with random nonces would open a different, empty balance next time.
  const again = keyRootFromSignature(await sign());
  if (root.some((byte, i) => byte !== again[i]))
    throw new Error(
      'the account gave two different signatures for the same message, so it could not open this balance again',
    );
  return root;
}
