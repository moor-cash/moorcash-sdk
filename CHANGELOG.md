# Changelog

## 0.1.1

- A private balance opens again with the public RPC of Robinhood Chain. Its limit on requests stopped version 0.1.0 once the
  Pool was a few weeks old. The SDK now asks for less at once, and waits up to a minute when a node allows no more for now.
- A deposit of a token like Tether goes through when an earlier approval of it is left over. The token refuses to change an
  approval that is not zero, so the old one is cleared first, or used when it already covers the deposit.
- Money held for a payment that never went out is available again once the payment's deadline has passed, also after a
  restart.
- Reading a private balance follows the web app's current code. A balance saved by 0.1.0 is read again once, on its own.

## 0.1.0

First version: public data and prices, and private balances with deposit, send, withdraw and swap on Robinhood Chain, in
Node and in browsers.
