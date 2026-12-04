// Sellsword Day 2 — hire Kira end-to-end.
// Flow: resolve kira.sellsword.eth (must be Available, price 0.5 HBAR) ->
// HCS HIRE message -> ENS status On Quest -> unpaid probe (402) -> x402 paid
// hire (0.5 HBAR, Blocky402) -> live-price loot outcome -> mirror-verify
// settlement -> HCS PAYMENT message -> ENS win/loss writeback -> HCS RESULT
// message -> verify ENS + HCS via mirror/Universal Resolver.
// Checkpointed in hidden_files/day2/hire-result.json: a completed payment is
// never repeated; interrupted runs resume from the last finished step.
import { wrapFetchWithPayment } from '@x402/fetch';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactHederaScheme } from '@x402/hedera/exact/client';
import { createClientHederaSigner, PrivateKey } from '@x402/hedera';
import { Client, AccountId, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { createPublicClient, createWalletClient, http, encodeFunctionData, toHex } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize, packetToBytes } from 'viem/ens';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const PAYER_ID = '0.0.11675897';
const EXPECTED_EVM = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const NETWORK = 'hedera:testnet';
const MIRROR = 'https://testnet.mirrornode.hedera.com';
const HIRE_URL = process.env.HIRE_URL || 'http://localhost:4021/hire/kira/signal-hunt';
const MAX_TINYBAR = '50000000'; // 0.5 HBAR hard cap
const RESOLVER = '0x3C9e057BdbfeC63b8c291d21125246D161a59D18';
const KIRA_ENS = 'kira.sellsword.eth';
const STATE_DIR = new URL('../../hidden_files/day2/', import.meta.url).pathname;
const DAY1_DIR = new URL('../../hidden_files/day1/', import.meta.url).pathname;
const RESULT_FILE = `${STATE_DIR}hire-result.json`;
const scan = (h) => `https://sepolia.etherscan.io/tx/${h}`;
const txLink = (id) => `https://hashscan.io/testnet/transaction/${id}`;
const topicLink = (id) => `https://hashscan.io/testnet/topic/${id}`;

mkdirSync(STATE_DIR, { recursive: true });
const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : {};
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));

const topic = JSON.parse(readFileSync(`${STATE_DIR}hcs-topic-result.json`, 'utf8')).topicId;
const seller = JSON.parse(readFileSync(`${DAY1_DIR}hedera-seller.json`, 'utf8')).accountId;
console.log(`HCS topic ${topic} ${topicLink(topic)} | seller ${seller} | hire URL ${HIRE_URL}`);

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const payerKey = PrivateKey.fromStringECDSA(ethWallet.privateKey);
const account = privateKeyToAccount(ethWallet.privateKey);

const publicClient = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com', { timeout: 30000 }) });
const walletClient = createWalletClient({ account, chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com', { timeout: 30000 }) });
if ((await publicClient.getChainId()) !== 11155111) throw new Error('Chain guard: not Sepolia');

const hedera = Client.forTestnet().setOperator(AccountId.fromString(PAYER_ID), payerKey);
hedera.setMaxAttempts(5);
hedera.setGrpcDeadline(30000);
const NODES = ['0.0.3', '0.0.4', '0.0.5', '0.0.6', '0.0.7', '0.0.8', '0.0.9', '0.0.10', '0.0.11'];

async function mirror(path) {
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(`${MIRROR}${path}`);
      if (!r.ok) throw new Error(`Mirror ${path}: HTTP ${r.status}`);
      return await r.json();
    } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  throw lastErr;
}
const mirrorBalance = async (id) => (await mirror(`/api/v1/accounts/${id}`)).balance.balance;

async function hcsSubmit(label, payload) {
  const message = JSON.stringify(payload);
  let lastErr;
  for (const node of NODES) {
    try {
      const tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(message).setNodeAccountIds([AccountId.fromString(node)]).execute(hedera);
      const receipt = await tx.getReceipt(hedera);
      const txId = tx.transactionId.toString();
      console.log(`HCS ${label}: seq ${receipt.topicSequenceNumber} tx ${txId} ${txLink(txId)}`);
      return { txId, sequence: receipt.topicSequenceNumber.toString(), hashscan: txLink(txId) };
    } catch (e) {
      lastErr = e;
      console.log(`HCS ${label}: node ${node} failed (${String(e.message || e).slice(0, 120)}) — checking mirror`);
      await new Promise((r) => setTimeout(r, 4000));
      const msgs = await mirror(`/api/v1/topics/${topic}/messages?limit=25&order=desc`).catch(() => null);
      const hit = msgs?.messages.find((m) => Buffer.from(m.message, 'base64').toString('utf8') === message);
      if (hit) {
        console.log(`HCS ${label}: landed despite client error, seq ${hit.sequence_number} @ ${hit.consensus_timestamp}`);
        return { txId: null, sequence: String(hit.sequence_number), consensusTimestamp: hit.consensus_timestamp, hashscan: topicLink(topic) };
      }
    }
  }
  throw lastErr;
}

const resolverAbi = [
  { type: 'function', name: 'setText', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'key', type: 'string' }, { name: 'value', type: 'string' }], outputs: [] },
  { type: 'function', name: 'multicall', stateMutability: 'nonpayable', inputs: [{ name: 'data', type: 'bytes[]' }], outputs: [{ name: 'results', type: 'bytes[]' }] },
];
const kiraDns = toHex(packetToBytes(normalize(KIRA_ENS)));

async function ensWrite(label, texts) {
  const calls = Object.entries(texts).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [kiraDns, k, v] }));
  const { request } = await publicClient.simulateContract({ account, address: RESOLVER, abi: resolverAbi, functionName: 'multicall', args: [calls] });
  console.log(`SIM OK: ENS ${label} (${calls.length} records)`);
  const hash = await walletClient.writeContract(request);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (receipt.status !== 'success') throw new Error(`ENS ${label} reverted: ${hash}`);
  console.log(`CONFIRMED: ENS ${label} ${scan(hash)} block ${receipt.blockNumber}`);
  return hash;
}

async function kiraTexts(keys) {
  const out = {};
  for (const k of keys) out[k] = await publicClient.getEnsText({ name: KIRA_ENS, key: k }).catch(() => null);
  return out;
}

// --- 1. ENS gate ----------------------------------------------------------
if (!result.ensBefore) {
  const [addr, texts] = await Promise.all([
    publicClient.getEnsAddress({ name: KIRA_ENS }),
    kiraTexts(['class', 'status', 'price_hbar', 'wins', 'losses', 'best_quest']),
  ]);
  console.log(`ENS ${KIRA_ENS}: addr=${addr} ${JSON.stringify(texts)}`);
  if (!addr || addr.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error(`Kira ENS addr mismatch: ${addr}`);
  if (texts.status !== 'Available') throw new Error(`Kira not Available (status=${texts.status}) — refusing to hire`);
  if (texts.price_hbar !== '0.5') throw new Error(`Kira price mismatch: ${texts.price_hbar}`);
  result.ensBefore = { addr, ...texts };
  save();
} else console.log(`ENS gate already passed: ${JSON.stringify(result.ensBefore)}`);

// --- 2. HCS HIRE ----------------------------------------------------------
if (!result.hireMessage) {
  result.hireMessage = await hcsSubmit('HIRE', {
    type: 'HIRE', mercenary: KIRA_ENS, quest: 'signal-hunt', client: PAYER_ID,
    priceHbar: 0.5, priceTinybar: MAX_TINYBAR, at: new Date().toISOString(),
  });
  save();
} else console.log(`HIRE message already on HCS: seq ${result.hireMessage.sequence}`);

// --- 3. ENS status On Quest ----------------------------------------------
if (!result.onQuestTx) {
  result.onQuestTx = await ensWrite('status=On Quest', { status: 'On Quest' });
  save();
} else console.log(`On Quest already written: ${scan(result.onQuestTx)}`);

// --- 4+5. x402 paid hire ---------------------------------------------------
if (!result.settlementTxId) {
  const payerBefore = await mirrorBalance(PAYER_ID);
  const sellerBefore = await mirrorBalance(seller);
  console.log(`Before: payer ${PAYER_ID} = ${payerBefore} tinybar; seller ${seller} = ${sellerBefore} tinybar`);
  if (payerBefore < 60_000_000) throw new Error('Payer below 0.6 HBAR — top up before hiring');
  result.payerBefore = payerBefore; result.sellerBefore = sellerBefore; save();

  const probe = await fetch(HIRE_URL, { method: 'POST' });
  console.log(`Unpaid probe POST ${HIRE_URL} -> HTTP ${probe.status}`);
  if (probe.status !== 402) throw new Error(`Expected 402 from unpaid probe, got ${probe.status} — refusing to pay an ungated route`);
  result.unpaidStatus = probe.status; save();

  const signer = createClientHederaSigner(PAYER_ID, PrivateKey.fromStringECDSA(ethWallet.privateKey), { network: NETWORK, nodeUrl: '0.testnet.hedera.com:50211' });
  const client = new x402Client()
    .register('hedera:*', new ExactHederaScheme(signer))
    .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: '0.0.0', maxAmountPerPayment: MAX_TINYBAR }] });
  const fetchWithPayment = wrapFetchWithPayment(fetch, client);
  const httpClient = new x402HTTPClient(client);

  console.log('Paying 0.5 HBAR via x402 (Blocky402 testnet facilitator)...');
  let response;
  try {
    response = await fetchWithPayment(HIRE_URL, { method: 'POST', signal: AbortSignal.timeout(420000) });
  } catch (e) {
    console.log(`Pay call threw (${e.message}); checking on-chain whether settlement landed...`);
    await new Promise((r) => setTimeout(r, 8000));
    const sNow = await mirrorBalance(seller);
    if (sNow - sellerBefore === 50000000) throw new Error(`Settlement appears to have landed (seller +50000000 tinybar) but the HTTP response was lost. Verify on HashScan for payer ${PAYER_ID} -> seller ${seller} before any retry.`);
    throw e;
  }
  console.log(`Paid hire -> HTTP ${response.status}`);
  const bodyText = await response.text();
  console.log(`Body: ${bodyText}`);
  if (!response.ok) {
    // A facilitator timeout can hide a landed settlement: mirror-check
    // before declaring failure, so a retry can never double-pay.
    let required = null;
    try { required = httpClient.getPaymentRequiredResponse((name) => response.headers.get(name)); } catch { /* header absent */ }
    console.log(`PaymentRequired detail: ${JSON.stringify(required).slice(0, 800)}`);
    await new Promise((r) => setTimeout(r, 8000));
    const sNow = await mirrorBalance(seller);
    if (sNow - sellerBefore === 50000000) throw new Error(`Settlement appears to have landed (seller +50000000 tinybar) despite HTTP ${response.status}. Verify on HashScan for payer ${PAYER_ID} -> seller ${seller} before any retry.`);
    result.lastPaymentError = { status: response.status, body: bodyText.slice(0, 300), required, at: new Date().toISOString(), sellerDeltaAfterError: sNow - sellerBefore };
    save();
    throw new Error(`Paid hire failed: HTTP ${response.status} (mirror confirms no settlement landed; safe to retry)`);
  }
  const body = JSON.parse(bodyText);
  if (!body.outcome || typeof body.outcome.win !== 'boolean') throw new Error('Hire response missing outcome');

  let settlement = null;
  if (response.headers.get('PAYMENT-RESPONSE')) {
    settlement = httpClient.getPaymentSettleResponse((name) => response.headers.get(name));
    console.log(`Settlement: ${JSON.stringify(settlement)}`);
  }
  const txId = settlement?.transaction ?? settlement?.transactionId ?? null;
  if (!txId) throw new Error('No settlement tx in PAYMENT-RESPONSE header');
  result.httpStatus = response.status;
  result.body = body;
  result.settlement = settlement;
  result.settlementTxId = txId;
  result.settlementHashscan = txLink(txId);
  save();
  console.log(`Settlement tx ${txId} ${txLink(txId)}`);

  await new Promise((r) => setTimeout(r, 5000));
  const payerAfter = await mirrorBalance(PAYER_ID);
  const sellerAfter = await mirrorBalance(seller);
  console.log(`After: payer = ${payerAfter} (delta ${payerAfter - payerBefore}); seller = ${sellerAfter} (delta ${sellerAfter - sellerBefore})`);
  if (sellerAfter - sellerBefore !== 50000000) throw new Error(`Seller delta ${sellerAfter - sellerBefore} != 50000000 — settlement not verified`);
  result.payerAfter = payerAfter; result.sellerAfter = sellerAfter;
  result.sellerDeltaTinybar = sellerAfter - sellerBefore;
  save();
} else console.log(`Payment already settled: ${result.settlementTxId} — not paying twice`);

const outcome = result.body.outcome;
const signal = result.body.signal;
console.log(`Outcome: win=${outcome.win} signedMoveBps=${outcome.signedMoveBps} lootHbar=${outcome.lootHbar}`);

// --- 6. HCS PAYMENT ---------------------------------------------------------
if (!result.paymentMessage) {
  result.paymentMessage = await hcsSubmit('PAYMENT', {
    type: 'PAYMENT', mercenary: KIRA_ENS, quest: 'signal-hunt',
    settlementTx: result.settlementTxId, settlementHashscan: result.settlementHashscan,
    amountTinybar: MAX_TINYBAR, amountHbar: 0.5, payer: PAYER_ID, payTo: seller,
    facilitator: 'Blocky402 testnet', at: new Date().toISOString(),
  });
  save();
} else console.log(`PAYMENT message already on HCS: seq ${result.paymentMessage.sequence}`);

// --- 7. ENS win/loss writeback ---------------------------------------------
if (!result.writebackTx) {
  const cur = await kiraTexts(['wins', 'losses', 'loss_streak']);
  const wins = Number(cur.wins || 0) + (outcome.win ? 1 : 0);
  const losses = Number(cur.losses || 0) + (outcome.win ? 0 : 1);
  const lossStreak = outcome.win ? 0 : Number(cur.loss_streak || 0) + 1;
  const status = lossStreak >= 3 ? 'Retired' : 'Available';
  result.writeback = { wins, losses, lossStreak, status };
  result.writebackTx = await ensWrite(`result writeback wins=${wins} losses=${losses} status=${status}`, {
    wins: String(wins), losses: String(losses), loss_streak: String(lossStreak), status,
    last_quest: 'Signal Hunt', last_result: outcome.win ? 'Win' : 'Loss',
    last_loot_hbar: String(outcome.lootHbar), last_settlement_tx: result.settlementTxId,
  });
  save();
} else console.log(`Writeback already done: ${scan(result.writebackTx)}`);

// --- 8. HCS RESULT ------------------------------------------------------------
if (!result.resultMessage) {
  result.resultMessage = await hcsSubmit('RESULT', {
    type: 'RESULT', mercenary: KIRA_ENS, quest: 'signal-hunt',
    win: outcome.win, signal: { direction: signal.direction, basis: signal.basis, entrySpot: signal.entrySpot },
    exitSpot: outcome.exitSpot, signedMoveBps: outcome.signedMoveBps,
    lootHbar: outcome.lootHbar, split: outcome.split,
    settlementTx: result.settlementTxId, ensWritebackTx: result.writebackTx,
    ensWritebackHashscan: scan(result.writebackTx),
    record: result.writeback, at: new Date().toISOString(),
  });
  save();
} else console.log(`RESULT message already on HCS: seq ${result.resultMessage.sequence}`);

// --- 9. Verify ------------------------------------------------------------------
await new Promise((r) => setTimeout(r, 3000));
const after = await kiraTexts(['wins', 'losses', 'loss_streak', 'status', 'last_result', 'last_loot_hbar', 'last_settlement_tx']);
console.log(`ENS after: ${JSON.stringify(after)}`);
const wb = result.writeback;
if (after.wins !== String(wb.wins) || after.losses !== String(wb.losses) || after.status !== wb.status || after.last_settlement_tx !== result.settlementTxId) {
  throw new Error(`ENS writeback verification failed: ${JSON.stringify(after)} vs ${JSON.stringify(wb)}`);
}
const msgs = await mirror(`/api/v1/topics/${topic}/messages?limit=25&order=asc`);
console.log(`HCS topic ${topic} messages: ${msgs.messages.length}`);
for (const m of msgs.messages) {
  const text = Buffer.from(m.message, 'base64').toString('utf8');
  console.log(`  seq ${m.sequence_number} @ ${m.consensus_timestamp}: ${text.slice(0, 200)}`);
}
const types = msgs.messages.map((m) => { try { return JSON.parse(Buffer.from(m.message, 'base64').toString('utf8')).type; } catch { return '?'; } });
for (const t of ['GENESIS', 'HIRE', 'PAYMENT', 'RESULT']) {
  if (!types.includes(t)) throw new Error(`HCS audit trail missing ${t}: ${types.join(',')}`);
}
result.ensAfter = after;
result.hcsTypes = types;
result.topicId = topic;
result.topicHashscan = topicLink(topic);
result.completedAt = new Date().toISOString();
save();
console.log(`HIRE DONE win=${outcome.win} settlement=${result.settlementTxId} ${result.settlementHashscan}`);
console.log(`RESULT ${JSON.stringify({ win: outcome.win, lootHbar: outcome.lootHbar, settlementTxId: result.settlementTxId, writeback: wb, hcsTypes: types })}`);
hedera.close();
