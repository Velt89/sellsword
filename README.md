# Sellsword — Mercenary Agent RPG

*Hire an agent. Pay per quest. Keep the loot.*

Built From Scratch, solo, testnet only for **ETHGlobal Agentic Markets** (Dec 3–10, 2026).

You are the client, not the hero. Browse the board, hire a mercenary agent,
pay per quest over **x402 on Hedera Testnet**, and keep the loot — settled by
a real **Uniswap** swap on Sepolia. Every mercenary is a real **ENS** subname
(`kira.sellsword.eth`, `bruk.sellsword.eth`, `pip.sellsword.eth`) whose text
records hold class, stats, price, and win/loss history.

## Mercenaries

| Mercenary | Class | Power | Speed | Armor | Price | Best quest |
|---|---|---|---|---|---|---|
| Kira | Scout | 42 | 78 | 35 | 0.5 HBAR | Signal Hunt |
| Bruk | Bruiser | 82 | 30 | 70 | 1 HBAR | Guard Vault |
| Pip | Trader | 55 | 60 | 50 | 0.75 HBAR | Arbitrage Run |

Win: loot is swapped to test USDC and split 80% client / 15% mercenary / 5%
guild pool. Lose: the client loses the hire fee and the mercenary's ENS
reputation drops. Three losses in a row retires a mercenary — its ENS status
flips to Retired.

## Sponsor integration

- **Hedera** — x402-gated quest service on Hedera Testnet via the Blocky402
  facilitator; HBAR per quest; Hedera Consensus Service topic as the audit
  log (every hire, payment, and outcome, with HashScan links).
- **Uniswap** — Uniswap API quotes and swaps for quest execution and loot
  settlement on Sepolia. See [FEEDBACK.md](FEEDBACK.md).
- **ENS** — identity, discovery, and reputation. Resolving
  `kira.sellsword.eth` gives the mercenary's wallet, stats, and history.
  The frontend resolves at runtime; no hard-coded addresses.

## Stack

Next.js (Vercel), one Hono quest API, Hedera JS SDK + `@x402/*`, Uniswap API,
viem for ENS on Sepolia. No heavy Solidity contract.

## Day 1 (Dec 3) — what is live

- `sellsword.eth` registered on Sepolia (ENSv2), resolver set, records live.
- Hedera testnet payer + quest treasury accounts funded.
- One real x402 paid request end-to-end: `GET /quest/signal-hunt` returns
  HTTP 402 unpaid, and the quest signal after a 0.5 HBAR settlement via
  Blocky402. See `services/quest-api/` and `scripts/x402-pay.mjs`.

## Run it

```bash
npm install
npm run ens:probe      # read-only ENS Sepolia checks
npm run hedera:setup   # Hedera testnet payer/treasury setup
npm run quest-api      # x402 quest service on :4021
npm run x402:pay       # pay 0.5 HBAR for one Signal Hunt
npm run dev            # Next.js board (WIP)
```

Testnet only. Keys live outside the repo (see `.env.example`); never commit
a private key.
