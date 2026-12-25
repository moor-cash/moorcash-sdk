import type { Hex } from 'viem';

export type MoorErrorCode =
  /** Not in the token list and not a token contract on this chain. */
  | 'unknown-token'
  /** No Uniswap pool connects the two tokens for this amount. */
  | 'no-route'
  /** The private balance does not cover the amount. */
  | 'insufficient-balance'
  /** It would, but part of it is in a payment the scan has not seen yet. */
  | 'settling'
  /** The public account does not hold the token amount being deposited. */
  | 'insufficient-tokens'
  /** The public account cannot pay the network fee. */
  | 'insufficient-gas'
  | 'invalid-address'
  /** More than the Pool takes in one deposit. */
  | 'deposit-cap'
  /** The price moved past the quote's `minOut`. */
  | 'price-moved'
  /** The Pool or the network refused it, and no money moved. */
  | 'refused'
  /**
   * Sent, but no answer came back. It may still arrive, so paying again could pay twice: look `hash` up first.
   */
  | 'unconfirmed'
  /** An approval or a joining step got no answer. The payment itself was never sent. */
  | 'interrupted'
  /** The RPC did not answer, or allows no more requests for now. Nothing was sent. */
  | 'offline'
  /**
   * What the RPC says of the Pool does not fit what was read before, or the saved scan could not be used. Sync again; if it
   * stays, close the balance and open it again. Payments already sent stand.
   */
  | 'scan'
  | 'wrong-chain'
  /** The proof could not be made. Nothing was sent. */
  | 'proof'
  /** A circuit file is not the one this package was built for. */
  | 'circuit-file';

/** Every failure the SDK names. `cause` holds the original error, which can contain your RPC URL. */
export class MoorError extends Error {
  override name = 'MoorError';
  readonly code: MoorErrorCode;
  /** The transaction, when one was sent. */
  readonly hash: Hex | undefined;

  constructor(code: MoorErrorCode, message: string, options?: ErrorOptions & { hash?: Hex }) {
    super(message, options);
    this.code = code;
    this.hash = options?.hash;
  }
}
