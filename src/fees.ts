import { swapFeeOf } from '@moor/circuits';
import { depositFeeOf, moorFeeOf } from '@moor/shielded';

/** What Moor takes, in the token's base units and out of the amount given. A private send is free. */
export const depositFee = (amount: bigint): bigint => depositFeeOf(amount);
export const withdrawalFee = (amount: bigint): bigint => moorFeeOf(amount);
export const swapFee = (amount: bigint): bigint => swapFeeOf(amount);
