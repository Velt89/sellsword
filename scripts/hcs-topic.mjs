// Sellsword Day 2 — Hedera Consensus Service audit topic.
// Creates the Sellsword audit topic (submit + admin key = payer/guild key),
// submits a genesis message, and verifies both via the mirror node.
// Testnet only. Idempotent: reuses the topic in the state file if present.
import { Client, AccountId, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const PAYER_ID = '0.0.11675897';
const EXPECTED_EVM = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const MIRROR = 'https://testnet.mirrornode.hedera.com';
const STATE_DIR = new URL('../../hidden_files/day2/', import.meta.url).pathname;
const RESULT_FILE = `${STATE_DIR}hcs-topic-result.json`;
const topicLink = (id) => `https://hashscan.io/testnet/topic/${id}`;
const txLink = (id) => `https://hashscan.io/testnet/transaction/${id}`;

mkdirSync(STATE_DIR, { recursive: true });
const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : {};
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const payerKey = PrivateKey.fromStringECDSA(ethWallet.privateKey);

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

const payerBefore = await mirror(`/api/v1/accounts/${PAYER_ID}`);
console.log(`Payer ${PAYER_ID}: ${payerBefore.balance.balance} tinybar (${payerBefore.balance.balance / 1e8} HBAR)`);
if (payerBefore.balance.balance < 100_000_000) throw new Error('Payer balance below 1 HBAR — top up before HCS work');

const client = Client.forTestnet().setOperator(AccountId.fromString(PAYER_ID), payerKey);
client.setMaxAttempts(5);
client.setGrpcDeadline(30000);

// gRPC to some testnet nodes times out from this egress (node 0.0.9 hit
// DEADLINE_EXCEEDED on first run; nothing landed). Rotate nodes and
// mirror-check between attempts so a landed tx is never duplicated.
const NODES = ['0.0.3', '0.0.4', '0.0.5', '0.0.6', '0.0.7', '0.0.8', '0.0.9', '0.0.10', '0.0.11'];
async function recentPayerTxs() {
  const j = await mirror(`/api/v1/transactions?account.id=${PAYER_ID}&limit=10&order=desc`);
  return j.transactions;
}
async function executeWithNodeRotation(label, makeTx, landedCheck) {
  let lastErr;
  for (const node of NODES) {
    try {
      console.log(`${label}: trying node ${node}...`);
      const tx = makeTx().setNodeAccountIds([AccountId.fromString(node)]);
      const resp = await tx.execute(client);
      const receipt = await resp.getReceipt(client);
      console.log(`${label}: SUCCESS via node ${node} tx ${resp.transactionId.toString()}`);
      return { resp, receipt };
    } catch (e) {
      lastErr = e;
      console.log(`${label}: node ${node} failed (${String(e.message || e).slice(0, 140)}) — mirror-checking before next node`);
      await new Promise((r) => setTimeout(r, 4000));
      const landed = await landedCheck().catch(() => null);
      if (landed) { console.log(`${label}: landed on-chain despite client error: ${JSON.stringify(landed)}`); return { landed }; }
    }
  }
  throw lastErr;
}

let topicId = result.topicId;
if (topicId) {
  console.log(`Topic already exists: ${topicId} ${topicLink(topicId)} — reusing`);
} else {
  console.log('Creating HCS audit topic...');
  const baselineTs = (await recentPayerTxs())[0]?.consensus_timestamp ?? '0';
  const { resp, receipt, landed } = await executeWithNodeRotation('TopicCreate', () => new TopicCreateTransaction()
    .setTopicMemo('Sellsword audit log — hires, x402 payments, quest results (Hedera Testnet)')
    .setAdminKey(payerKey.publicKey)
    .setSubmitKey(payerKey.publicKey), async () => {
    const txs = await recentPayerTxs();
    const hit = txs.find((t) => t.name === 'CONSENSUSCREATETOPIC' && t.result === 'SUCCESS' && t.consensus_timestamp > baselineTs);
    return hit ? { topicId: hit.entity_id, txId: hit.transaction_id } : null;
  });
  topicId = landed ? landed.topicId : receipt.topicId.toString();
  const txId = landed ? landed.txId : resp.transactionId.toString();
  console.log(`Topic created: ${topicId} tx ${txId} ${txLink(txId)}`);
  result.topicId = topicId;
  result.createTxId = txId;
  result.createTxHashscan = txLink(txId);
  result.topicHashscan = topicLink(topicId);
  result.createdAt = new Date().toISOString();
  save();
}

// Genesis message (once)
if (!result.genesisTxId) {
  const genesis = JSON.stringify({
    type: 'GENESIS', guild: 'sellsword.eth', network: 'hedera:testnet',
    note: 'Sellsword audit log: every hire, x402 payment, and quest result is recorded here. ETHGlobal Agentic Markets (testnet).',
    at: new Date().toISOString(),
  });
  const { resp, receipt, landed } = await executeWithNodeRotation('GenesisSubmit', () => new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(genesis), async () => {
    const msgs = await mirror(`/api/v1/topics/${topicId}/messages?limit=5&order=asc`);
    const hit = msgs.messages.find((m) => Buffer.from(m.message, 'base64').toString('utf8') === genesis);
    return hit ? { sequence: hit.sequence_number, consensusTimestamp: hit.consensus_timestamp } : null;
  });
  const txId = landed ? `consensus ${landed.consensusTimestamp}` : resp.transactionId.toString();
  const seq = landed ? landed.sequence : receipt.topicSequenceNumber.toString();
  console.log(`Genesis message submitted: seq ${seq} tx ${txId} ${landed ? topicLink(topicId) : txLink(txId)}`);
  result.genesisTxId = txId;
  result.genesisTxHashscan = landed ? topicLink(topicId) : txLink(txId);
  result.genesisSequence = String(seq);
  save();
} else {
  console.log(`Genesis already submitted: ${result.genesisTxId} seq ${result.genesisSequence}`);
}

// Verify via mirror
await new Promise((r) => setTimeout(r, 5000));
const topic = await mirror(`/api/v1/topics/${topicId}`);
console.log(`Mirror topic: memo="${topic.memo}" admin_key=${topic.admin_key ? 'set' : 'null'} submit_key=${topic.submit_key ? 'set' : 'null'}`);
const msgs = await mirror(`/api/v1/topics/${topicId}/messages?limit=10&order=asc`);
console.log(`Mirror messages: ${msgs.messages.length}`);
for (const m of msgs.messages) {
  const text = Buffer.from(m.message, 'base64').toString('utf8');
  console.log(`  seq ${m.sequence_number} @ ${m.consensus_timestamp}: ${text.slice(0, 160)}`);
}
const payerAfter = await mirror(`/api/v1/accounts/${PAYER_ID}`);
console.log(`Payer after: ${payerAfter.balance.balance} tinybar (delta ${payerAfter.balance.balance - payerBefore.balance.balance})`);
result.payerBalanceTinybar = payerAfter.balance.balance;
result.verifiedAt = new Date().toISOString();
save();
console.log(`HCS TOPIC DONE ${topicId} ${topicLink(topicId)}`);
client.close();
