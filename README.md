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

## Day 2 (Dec 4) — hire flow live

- All three mercenary subnames registered on Sepolia (ENSv2) through a
  UserRegistry subregistry (`0xE8398d7e9FEC3B89A798c66CCE0Ed4C1B7129201`)
  linked both ways to `sellsword.eth`, records on the Day 1
  PermissionedResolver: `kira.sellsword.eth`, `bruk.sellsword.eth`,
  `pip.sellsword.eth` — each resolves to the guild wallet plus class, stats,
  price, wins/losses, and status text records (verified via the Universal
  Resolver). See `scripts/ens-subnames.mjs`.
- HCS audit topic live on Hedera Testnet:
  [0.0.11720868](https://hashscan.io/testnet/topic/0.0.11720868) — every
  hire, payment, and result lands here. See `scripts/hcs-topic.mjs`.
- First full hire end-to-end (`scripts/hire-kira.mjs` +
  `POST /hire/kira/signal-hunt`): ENS gate (Kira Available, 0.5 HBAR) →
  HCS HIRE → ENS status `On Quest` → unpaid HTTP 402 → x402 paid HTTP 200,
  0.5 HBAR settled via Blocky402
  ([tx 0.0.7162784@1796344150.126163820](https://hashscan.io/testnet/transaction/0.0.7162784@1796344150.126163820),
  mirror-verified) → live-price outcome: Kira's short signal (ETH-USD
  1621.035 → 1623.265 over the quest window, +13.76 bps against the signal)
  **lost**, loot 0 → loss written to `kira.sellsword.eth` (wins 0, losses 1,
  status back to Available) → HCS PAYMENT + RESULT messages complete the
  audit trail (sequences 1–4: GENESIS, HIRE, PAYMENT, RESULT).
- `GET /mercenaries/kira` resolves Kira's ENS subname live from the quest
  API. Dec 5 replaces the price-window exit leg with a real Uniswap swap and
  settles loot in test USDC (80/15/5).

## Run it

```bash
npm install
npm run ens:probe      # read-only ENS Sepolia checks
npm run ens:subnames   # UserRegistry + kira/bruk/pip subnames + records
npm run hedera:setup   # Hedera testnet payer/treasury setup
npm run hcs:topic      # HCS audit topic (create + genesis)
npm run quest-api      # x402 quest service on :4021
npm run x402:pay       # Day 1: pay 0.5 HBAR for one Signal Hunt quote
npm run hire:kira      # Day 2: full Kira hire (ENS + x402 + HCS + writeback)
npm run dev            # Next.js board (WIP)
```

Testnet only. Keys live outside the repo (see `.env.example`); never commit
a private key.
