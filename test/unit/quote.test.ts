import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { encodeAbiParameters, toFunctionSelector, type Hex } from 'viem';
import { afterEach, expect, it } from 'vitest';

import { NATIVE_COIN, createMoor, robinhood } from '../../src/index';

const USDG = robinhood.tokens[0]!.address;
const V2 = toFunctionSelector('getAmountsOut(uint256,address[])');

interface Question {
  id: number;
  method: string;
  params: [{ data: Hex }];
}
let server: Server;
afterEach(() => server.close());

/** An RPC on which only Uniswap v2 has a pool; `others` is its answer to every other question. */
async function rpc(others: { status: number; error: { code: number; message: string } }) {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const asked = [JSON.parse(body) as Question | Question[]].flat();
      const amounts = encodeAbiParameters([{ type: 'uint256[]' }], [[10n ** 18n, 3_000_000_000n]]);
      const answers = asked.map(({ id, params }) =>
        params[0].data.startsWith(V2)
          ? { jsonrpc: '2.0', id, result: amounts }
          : { jsonrpc: '2.0', id, error: others.error },
      );
      response.statusCode = others.status;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(answers));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const quote = (rpcUrl: string) =>
  createMoor({ rpcUrl }).quote({ from: NATIVE_COIN, to: USDG, amount: 10n ** 18n });

it('takes the pool that exists when the others do not', async () => {
  const reverts = { status: 200, error: { code: 3, message: 'execution reverted' } };
  const { amountOut, minOut, fee, via } = await quote(await rpc(reverts));
  expect({ amountOut, minOut, fee, via }).toEqual({
    amountOut: 3_000_000_000n,
    minOut: 2_985_000_000n,
    fee: 2n * 10n ** 15n,
    via: 'Uniswap v2',
  });
});

it('gives no price at all when the RPC answered for only some of the pools', async () => {
  // Word for word what the public RPC says.
  const message = 'Rate Limit Hit, limit will reset in 60 seconds';
  const limited = { status: 200, error: { code: 429, message } };
  await expect(quote(await rpc(limited))).rejects.toMatchObject({ code: 'offline' });
});
