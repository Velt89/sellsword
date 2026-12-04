// Sellsword quest API — x402-gated quest service on Hedera Testnet.
// Day 1: one paid route (Signal Hunt quote) settling HBAR via Blocky402
// testnet facilitator. The resource server never holds facilitator keys;
// Blocky402 co-signs as fee payer and settles on-chain.
// Day 2: hire flow for Kira — POST /hire/kira/signal-hunt runs the quest
// after payment and returns a live-price loot outcome; GET /mercenaries/kira
// resolves Kira's ENS subname live. Dec 5 replaces the exit-price leg with a
// real Uniswap swap on Sepolia and settles loot in test USDC.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactHederaScheme } from '@x402/hedera/exact/server';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { readFileSync, existsSync } from 'node:fs';

const PORT = Number(process.env.PORT || 4021);
const FACILITATOR_URL = process.env.FACILITATOR_URL || 'https://api.testnet.blocky402.com';
const NETWORK = 'hedera:testnet';
const KIRA_PRICE_TINYBAR = '50000000'; // 0.5 HBAR — Kira, Scout
const KIRA_PRICE_HBAR = 0.5;
const OUTCOME_WINDOW_MS = Number(process.env.OUTCOME_WINDOW_MS || 20000);

function loadSeller() {
  if (process.env.SELLER_ACCOUNT_ID) return process.env.SELLER_ACCOUNT_ID;
  const f = new URL('../../../hidden_files/day1/hedera-seller.json', import.meta.url).pathname;
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')).accountId;
  throw new Error('Seller account unknown: run scripts/hedera-setup.mjs first or set SELLER_ACCOUNT_ID');
}
const SELLER = loadSeller();

const ensClient = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com', { timeout: 20000 }) });

async function resolveKira() {
  const name = 'kira.sellsword.eth';
  const keys = ['class', 'power', 'speed', 'armor', 'price_hbar', 'best_quest', 'wins', 'losses', 'status', 'description'];
  const [addr, resolver, ...texts] = await Promise.all([
    ensClient.getEnsAddress({ name }).catch(() => null),
    ensClient.getEnsResolver({ name }).catch(() => null),
    ...keys.map((k) => ensClient.getEnsText({ name, key: k }).catch(() => null)),
  ]);
  const records = Object.fromEntries(keys.map((k, i) => [k, texts[i]]));
  return { name, addr, resolver, records };
}

// --- Live price sources -------------------------------------------------
async function coinbaseSpot() {
  const r = await fetch('https://api.coinbase.com/v2/prices/ETH-USD/spot', { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  const spot = Number(j?.data?.amount);
  if (!Number.isFinite(spot) || spot <= 0) throw new Error('Coinbase spot unavailable');
  return spot;
}

async function signalDirection() {
  // Kira's signal: 24h momentum. Primary: Binance 24h ticker.
  try {
    const r = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=ETHUSDT', { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    const pct = Number(j?.priceChangePercent);
    if (Number.isFinite(pct)) return { direction: pct >= 0 ? 'long' : 'short', basis: 'binance-24h-momentum', change24hPct: pct };
  } catch { /* fall through */ }
  // Fallback: Coinbase Exchange 24h stats (last vs open).
  const r = await fetch('https://api.exchange.coinbase.com/products/ETH-USD/stats', { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  const open = Number(j?.open); const last = Number(j?.last);
  if (!Number.isFinite(open) || !Number.isFinite(last) || open <= 0) throw new Error('No live signal source available');
  const pct = ((last - open) / open) * 100;
  return { direction: pct >= 0 ? 'long' : 'short', basis: 'coinbase-exchange-24h', change24hPct: pct };
}

async function runSignalHunt() {
  const signal = await signalDirection();
  const entry = await coinbaseSpot();
  const entryAt = new Date().toISOString();
  await new Promise((r) => setTimeout(r, OUTCOME_WINDOW_MS));
  const exit = await coinbaseSpot();
  const exitAt = new Date().toISOString();
  const rawBps = ((exit - entry) / entry) * 10000;
  const signedBps = signal.direction === 'long' ? rawBps : -rawBps;
  const win = signedBps > 0;
  // Loot: hire fee scaled by the live move (capped). Dec 5 settles the same
  // split in test USDC from a real Uniswap swap instead of the price window.
  const lootHbar = win ? Math.round(KIRA_PRICE_HBAR * (1 + Math.min(signedBps, 1000) / 1000) * 1e6) / 1e6 : 0;
  const split = {
    clientHbar: Math.round(lootHbar * 0.8 * 1e6) / 1e6,
    mercenaryHbar: Math.round(lootHbar * 0.15 * 1e6) / 1e6,
    guildHbar: Math.round(lootHbar * 0.05 * 1e6) / 1e6,
  };
  return {
    signal: { pair: 'ETH-USD', ...signal, entrySpot: entry, entryAt, source: 'coinbase-spot' },
    outcome: {
      win, exitSpot: exit, exitAt, windowMs: OUTCOME_WINDOW_MS,
      moveBps: Math.round(rawBps * 100) / 100, signedMoveBps: Math.round(signedBps * 100) / 100,
      lootHbar, split,
      rule: 'Win if live ETH-USD moves in the signal direction over the quest window; loot = fee scaled by the move (cap +100%). Dec 5: exit leg becomes a real Uniswap swap, loot settled in test USDC 80/15/5.',
    },
  };
}

// --- App ----------------------------------------------------------------
const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL, timeoutMs: 300000 });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  NETWORK,
  new ExactHederaScheme({ defaultAssets: { [NETWORK]: { asset: '0.0.0', decimals: 8 } } }),
);

const app = new Hono();

app.get('/health', (c) => c.json({ ok: true, service: 'sellsword-quest-api', network: NETWORK, facilitator: FACILITATOR_URL, seller: SELLER }));

app.get('/mercenaries/kira', async (c) => {
  try {
    const kira = await resolveKira();
    return c.json({ mercenary: kira, source: 'ENS Sepolia via Universal Resolver (live)' });
  } catch (e) {
    return c.json({ error: `ENS resolution failed: ${e.shortMessage || e.message}` }, 502);
  }
});

const kiraAccepts = [{
  scheme: 'exact',
  network: NETWORK,
  payTo: SELLER,
  price: { amount: KIRA_PRICE_TINYBAR, asset: '0.0.0' },
  maxTimeoutSeconds: 600,
}];

app.use(
  paymentMiddleware(
    {
      'GET /quest/signal-hunt': { accepts: kiraAccepts, description: 'Signal Hunt — Kira the Scout buys a live price signal (0.5 HBAR per quest)' },
      'POST /hire/kira/signal-hunt': { accepts: kiraAccepts, description: 'Hire Kira the Scout for Signal Hunt — 0.5 HBAR, live-price loot outcome' },
    },
    resourceServer,
  ),
);

app.get('/quest/signal-hunt', async (c) => {
  // Day 1 route, kept: paid signal quote.
  let signal = null;
  try {
    const spot = await coinbaseSpot();
    signal = { pair: 'ETH-USD', spot: String(spot), source: 'coinbase-spot', at: new Date().toISOString() };
  } catch (e) {
    signal = { pair: 'ETH-USD', spot: null, source: 'unavailable', error: String(e), at: new Date().toISOString() };
  }
  return c.json({
    quest: 'signal-hunt',
    mercenary: { name: 'Kira', class: 'Scout', ens: 'kira.sellsword.eth', priceHbar: 0.5 },
    signal,
    note: 'Paid via x402 on Hedera Testnet (Blocky402 facilitator). Settlement tx is in the PAYMENT-RESPONSE header.',
  });
});

app.post('/hire/kira/signal-hunt', async (c) => {
  // Day 2 hire flow: payment settled by the middleware before this handler
  // runs; the quest outcome is decided by the live ETH-USD price window.
  const { signal, outcome } = await runSignalHunt();
  return c.json({
    quest: 'signal-hunt',
    mercenary: { name: 'Kira', class: 'Scout', ens: 'kira.sellsword.eth', priceHbar: KIRA_PRICE_HBAR },
    signal,
    outcome,
    note: 'Hired and paid via x402 on Hedera Testnet (Blocky402 facilitator). Settlement tx is in the PAYMENT-RESPONSE header. Win/loss is written to kira.sellsword.eth by the hire client; the full trail lands on the HCS audit topic.',
  });
});

serve({ fetch: app.fetch, port: PORT });
console.log(`sellsword quest-api on :${PORT} seller=${SELLER} facilitator=${FACILITATOR_URL} network=${NETWORK}`);
console.log('Free: GET /mercenaries/kira (live ENS resolution)');
console.log('Paid: GET /quest/signal-hunt, POST /hire/kira/signal-hunt — 0.5 HBAR (50000000 tinybar)');
