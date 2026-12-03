// Sellsword Day 1 — pay for one quest via x402 on Hedera Testnet.
// Payer 0.0.11675897 (Tzer0 ECDSA key) -> quest treasury, 0.5 HBAR,
// settled by the Blocky402 testnet facilitator behind the quest API.
// Spend controls cap this client at exactly one 0.5 HBAR payment.
import { wrapFetchWithPayment } from '@x402/fetch';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactHederaScheme } from '@x402/hedera/exact/client';
import { createClientHederaSigner, PrivateKey } from '@x402/hedera';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const PAYER_ID = '0.0.11675897';
const EXPECTED_EVM = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const NETWORK = 'hedera:testnet';
const MIRROR = 'https://testnet.mirrornode.hedera.com';
const QUEST_URL = process.env.QUEST_URL || 'http://localhost:4021/quest/signal-hunt';
const MAX_TINYBAR = '50000000'; // 0.5 HBAR hard cap
const STATE_DIR = new URL('../../hidden_files/day1/', import.meta.url).pathname;
const RESULT_FILE = `${STATE_DIR}x402-result.json`;

mkdirSync(STATE_DIR, { recursive: true });
if (existsSync(RESULT_FILE)) {
  const prev = JSON.parse(readFileSync(RESULT_FILE, 'utf8'));
  if (prev.settlementTxId) { console.log(`Already paid in a prior run: ${prev.settlementTxId} — not paying twice.`); process.exit(0); }
}

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);

async function mirrorBalance(id) {
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(`${MIRROR}/api/v1/accounts/${id}`);
      if (!r.ok) throw new Error(`Mirror HTTP ${r.status}`);
      const j = await r.json();
      return j.balance.balance;
    } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  throw lastErr;
}

const sellerFile = `${STATE_DIR}hedera-seller.json`;
const seller = existsSync(sellerFile) ? JSON.parse(readFileSync(sellerFile, 'utf8')).accountId : null;
const payerBefore = await mirrorBalance(PAYER_ID);
const sellerBefore = seller ? await mirrorBalance(seller) : null;
console.log(`Before: payer ${PAYER_ID} = ${payerBefore} tinybar; seller ${seller} = ${sellerBefore} tinybar`);
console.log(`Unpaid probe (expect 402):`);
const probe = await fetch(QUEST_URL);
console.log(`  GET ${QUEST_URL} -> HTTP ${probe.status}`);
if (probe.status !== 402) throw new Error(`Expected 402 from unpaid probe, got ${probe.status} — refusing to pay an ungated route.`);

const signer = createClientHederaSigner(PAYER_ID, PrivateKey.fromStringECDSA(ethWallet.privateKey), { network: NETWORK });
const client = new x402Client()
  .register('hedera:*', new ExactHederaScheme(signer))
  .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: '0.0.0', maxAmountPerPayment: MAX_TINYBAR }] });
const fetchWithPayment = wrapFetchWithPayment(fetch, client);
const httpClient = new x402HTTPClient(client);

console.log(`Paying 0.5 HBAR via x402 (Blocky402 testnet facilitator)...`);
let response;
try {
  response = await fetchWithPayment(QUEST_URL, { method: 'GET' });
} catch (e) {
  // A lost response must never become a double payment: check whether the
  // settlement landed on-chain before surfacing the error.
  console.log(`Pay call threw (${e.message}); checking on-chain whether settlement landed...`);
  await new Promise((r) => setTimeout(r, 8000));
  const sNow = seller ? await mirrorBalance(seller) : null;
  if (sNow !== null && sNow - sellerBefore === 50000000) {
    throw new Error(`Settlement appears to have landed (seller +50000000 tinybar) but the HTTP response was lost. Verify on HashScan for payer ${PAYER_ID} -> seller ${seller} before any retry.`);
  }
  throw e;
}
console.log(`Paid request -> HTTP ${response.status}`);
const bodyText = await response.text();
console.log(`Body: ${bodyText}`);
if (!response.ok) throw new Error(`Paid request failed: HTTP ${response.status}`);

let settlement = null;
const prHeader = response.headers.get('PAYMENT-RESPONSE');
if (prHeader) {
  settlement = httpClient.getPaymentSettleResponse((name) => response.headers.get(name));
  console.log(`Settlement: ${JSON.stringify(settlement)}`);
}
const txId = settlement?.transaction ?? settlement?.transactionId ?? null;
const hashscan = txId ? `https://hashscan.io/testnet/transaction/${txId}` : null;
if (hashscan) console.log(`HashScan: ${hashscan}`);

await new Promise((r) => setTimeout(r, 5000));
const payerAfter = await mirrorBalance(PAYER_ID);
const sellerAfter = seller ? await mirrorBalance(seller) : null;
console.log(`After: payer = ${payerAfter} tinybar (delta ${payerAfter - payerBefore}); seller = ${sellerAfter} tinybar (delta ${sellerAfter - sellerBefore})`);

const result = {
  questUrl: QUEST_URL, payer: PAYER_ID, seller, amountTinybar: MAX_TINYBAR, amountHbar: 0.5,
  httpStatus: response.status, body: JSON.parse(bodyText), settlement, settlementTxId: txId, hashscan,
  payerBefore, payerAfter, sellerBefore, sellerAfter,
  sellerDeltaTinybar: sellerAfter - sellerBefore, at: new Date().toISOString(),
};
writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));
if (result.sellerDeltaTinybar !== 50000000) console.log(`WARNING: seller delta ${result.sellerDeltaTinybar} != 50000000 — check mirror lag / settlement record.`);
console.log(`X402 DONE tx=${txId} ${hashscan ?? ''}`);
