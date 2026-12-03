// Sellsword quest API — x402-gated quest service on Hedera Testnet.
// Day 1: one paid route (Signal Hunt quote) settling HBAR via Blocky402
// testnet facilitator. The resource server never holds facilitator keys;
// Blocky402 co-signs as fee payer and settles on-chain.
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactHederaScheme } from '@x402/hedera/exact/server';
import { readFileSync, existsSync } from 'node:fs';

const PORT = Number(process.env.PORT || 4021);
const FACILITATOR_URL = process.env.FACILITATOR_URL || 'https://api.testnet.blocky402.com';
const NETWORK = 'hedera:testnet';
const KIRA_PRICE_TINYBAR = '50000000'; // 0.5 HBAR — Kira, Scout

function loadSeller() {
  if (process.env.SELLER_ACCOUNT_ID) return process.env.SELLER_ACCOUNT_ID;
  const f = new URL('../../../hidden_files/day1/hedera-seller.json', import.meta.url).pathname;
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8')).accountId;
  throw new Error('Seller account unknown: run scripts/hedera-setup.mjs first or set SELLER_ACCOUNT_ID');
}
const SELLER = loadSeller();

const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
const resourceServer = new x402ResourceServer(facilitatorClient).register(
  NETWORK,
  new ExactHederaScheme({ defaultAssets: { [NETWORK]: { asset: '0.0.0', decimals: 8 } } }),
);

const app = new Hono();

app.get('/health', (c) => c.json({ ok: true, service: 'sellsword-quest-api', network: NETWORK, facilitator: FACILITATOR_URL, seller: SELLER }));

app.use(
  paymentMiddleware(
    {
      'GET /quest/signal-hunt': {
        accepts: [
          {
            scheme: 'exact',
            network: NETWORK,
            payTo: SELLER,
            price: { amount: KIRA_PRICE_TINYBAR, asset: '0.0.0' },
            maxTimeoutSeconds: 120,
          },
        ],
        description: 'Signal Hunt — Kira the Scout buys a live price signal (0.5 HBAR per quest)',
      },
    },
    resourceServer,
  ),
);

app.get('/quest/signal-hunt', async (c) => {
  // Day 1 signal: live ETH price from a public source. Dec 5 wires the
  // Uniswap swap outcome to this signal; Day 1 proves the paid request.
  let signal = null;
  try {
    const r = await fetch('https://api.coinbase.com/v2/prices/ETH-USD/spot');
    const j = await r.json();
    signal = { pair: 'ETH-USD', spot: j?.data?.amount ?? null, source: 'coinbase-spot', at: new Date().toISOString() };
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

serve({ fetch: app.fetch, port: PORT });
console.log(`sellsword quest-api on :${PORT} seller=${SELLER} facilitator=${FACILITATOR_URL} network=${NETWORK}`);
console.log(`Paid route: GET /quest/signal-hunt — 0.5 HBAR (50000000 tinybar)`);
