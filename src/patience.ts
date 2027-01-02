import { HttpRequestError, LimitExceededRpcError, RpcRequestError, type Transport } from 'viem';

import { finds } from './submit';

/** A public node counts requests by the minute, so by the end of these it has begun to count anew. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the node had too many requests for now. It did nothing with this one. */
const isOverLimit = (e: unknown) =>
  finds(
    e,
    (x) =>
      x instanceof LimitExceededRpcError ||
      (x instanceof HttpRequestError && x.status === 429) ||
      (x instanceof RpcRequestError && x.code === 429),
  );

/** Asks again, later and later, while the node allows no more requests. Any other failure is told at once. */
export const patient =
  (transport: Transport): Transport =>
  (options) => {
    const inner = transport(options);
    const request = async (...question: Parameters<typeof inner.request>) => {
      for (const wait of WAITS_MS) {
        try {
          return await inner.request(...question);
        } catch (e) {
          if (!isOverLimit(e)) throw e;
          await delay(wait);
        }
      }
      return inner.request(...question);
    };
    return { ...inner, request: request as typeof inner.request };
  };
