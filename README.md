# Moor SDK

Use a [Moor](https://moor.cash) private balance from your own program: deposit, send, withdraw and swap. This
version works on Robinhood Chain, and more chains will follow. Proofs are made on your machine, and there is no Moor
server in between. The SDK talks to the blockchain through the RPC you choose, and downloads the proving files once.

A private balance opened here is the same one the account has on moor.cash.

## Install

```sh
npm install --allow-remote=root https://github.com/moor-cash/moorcash-sdk/releases/download/v0.1.1/moorcash-sdk-0.1.1.tgz viem
```

npm 12 and later install from a web address only with that flag, or with `allow-remote=root` in the project's `.npmrc`. pnpm
needs neither.

Node 24 or later, or a current browser. Every kind of payment is tested in Node, Chromium, Firefox and WebKit, the engine
of Safari.

## Read prices and the Pool

This part needs no key.

```ts
import { createMoor } from '@moorcash/sdk';
import { parseUnits } from 'viem';

const moor = createMoor({ rpcUrl: 'https://…' });

const usdg = await moor.token('USDG');
const nvda = await moor.token('NVDA');
const quote = await moor.quote({
  from: usdg.address,
  to: nvda.address,
  amount: parseUnits('100', usdg.decimals),
});

quote.amountOut; // what 100 USDG buys now, after Moor's fee
quote.minOut; // the least the swap accepts, 0.5% below that unless you pass `slippage`
```

Amounts are always bigints in the token's base units. `NATIVE_COIN` stands for ETH.

`moor.token` finds a symbol only in Moor's own list, because anyone can deploy a token called USDG. Any other token works
by its contract address and comes back with `listed: false`.

## Open a private balance and pay

```ts
import { NATIVE_COIN, createMoor } from '@moorcash/sdk';
import { fileStorage, nodeProver } from '@moorcash/sdk/node';
import { parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const prover = await nodeProver({ directory: './moor-circuit' }); // 37 MB, downloaded once
const storage = fileStorage('./moor.db');
const balance = await createMoor().open({
  account: privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`),
  prover,
  storage,
});

const deposit = await balance.deposit({ token: NATIVE_COIN, amount: parseEther('1') });
await deposit.settled(); // a few seconds, then the money can be spent

const sent = await balance.send({
  token: NATIVE_COIN,
  amount: parseEther('0.2'),
  to: 'moor1…',
  memo: 'Invoice 42',
});
await sent.settled(); // the change is back in the balance

await balance.withdraw({ token: NATIVE_COIN, amount: parseEther('0.1'), to: '0x…' });

balance.close();
storage.close();
await prover.close();
```

| Call                                | What it does                                                        | Moor's fee |
| ----------------------------------- | ------------------------------------------------------------------- | ---------- |
| `deposit({ token, amount })`        | Moves money from the public account into the private balance        | 0.15%      |
| `send({ token, amount, to, memo })` | Pays a Moor address, with an optional memo of up to 64 bytes        | free       |
| `withdraw({ token, amount, to })`   | Pays a public account; it receives `amount` less the fee            | 0.15%      |
| `swap(quote)`                       | Trades inside the private balance on the terms of a quote           | 0.20%      |
| `balances()`, `history()`           | What the balance holds and did, as of the last `sync()`             |            |
| `address`, `newAddress()`           | Where others can pay you; a new address cannot be tied to the first |            |

The account also pays the network fee of each transaction. Payments made at the same time are sent one after another. A
large payment out of many small ones first joins them, one transaction at a time; pass `onStep` to follow along.

### When something goes wrong

A payment that fails throws a `MoorError` with a `code`, such as `insufficient-balance`, `settling`, `price-moved` or
`offline`. Arguments that make no sense throw a `RangeError` or a `TypeError`.

A payment spends whole notes. What is left of them can be spent again only once `settled()` resolves; until then a payment
that needs it fails with `settling`.

One needs care. `unconfirmed` means the payment was sent and no answer came back, so it may still arrive. Look up `hash`
before you pay again, or you could pay twice.

`cause` holds the original error, which can contain your RPC URL. If that URL has an API key in it, keep `cause` out of
your logs.

## In a browser

Proofs run in workers, one for each core up to 8. Make a file for them, `moor-worker.js`:

```js
import '@moorcash/sdk/worker';
```

```ts
import { createMoor } from '@moorcash/sdk';
import { browserProver, browserStorage } from '@moorcash/sdk/browser';

const prover = browserProver({
  worker: () => new Worker(new URL('./moor-worker.js', import.meta.url), { type: 'module' }),
});
const balance = await createMoor().open({
  account,
  prover,
  storage: browserStorage(),
});
```

The page needs no cross-origin isolation headers. A strict Content-Security-Policy has to allow
`'wasm-unsafe-eval'` for scripts, your own origin for workers, and connections to `https://moor.cash` and to your RPC.

## Keys

`open` derives the private balance from a signature of `account`. The SDK never writes the key or that signature to disk,
logs it, puts it in an error or sends it anywhere. What a saved scan holds about the balance is encrypted with a key
derived from the account's; the Pool's public notes in it are not.

To hand a private balance to a program without its public account, pass `keyRoot` from `keyRootOf(account)` instead. Those
64 bytes can spend the whole private balance on every chain, so guard them like the private key.

**Do not ask visitors of your site to sign this message.** It says to sign it only in the Moor app, and anyone who gets
the signature can take the signer's private balance. The SDK is for accounts your own program holds. To be paid
privately, all you need from someone is their Moor address.

## What others can see

- The public account sends every transaction, so the chain shows that it uses Moor, and when.
- Deposits and withdrawals show their amount, token and public account. Swaps show both tokens and amounts. A private send
  shows none of that, nor who received it.
- The more notes the Pool holds, the better each payment is hidden. `moor.pool()` tells you how many there are. In a Pool
  with few of them, a withdrawal soon after a deposit of a similar amount is easy to match.
- Your RPC sees your IP address and what you ask for. It is also trusted for prices and for the address a token deposit
  approves, so choose one you trust. When you choose none, the times of the Pool's blocks come from a second public RPC,
  which sees your IP address too; it is asked about the same blocks for everyone.

## Work on the SDK

```sh
git clone --recurse-submodules https://github.com/moor-cash/moorcash-sdk
pnpm install
pnpm build:core    # compiles the prover; needs Rust through rustup
pnpm test          # quick tests
pnpm test:proof    # real proofs, checked by a verifier written on another library
pnpm test:fork     # every kind of payment on a private copy of Robinhood Chain, in Node and three browsers;
                   # needs Foundry and `pnpm exec playwright install`
pnpm test:package  # installs the packed package in an empty project
```

Keys and scanning come from the web app's own packages, in `interface/` at a fixed commit. Change them there, then move the
submodule. The prover is in `prover/` (Rust) and `src/prover/`. After a change to its `Cargo.lock`, run
`node prover/notices.mjs`.

## License

[MIT](LICENSE). That covers the parts of Moor's web app in this package too: their owner licenses them under MIT here, while
the web app's own repository stays under GPL-3.0. The Rust libraries inside the prover are listed with their notices in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
