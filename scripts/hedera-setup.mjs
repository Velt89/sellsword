// Sellsword Day 1 — Hedera testnet setup.
// Payer: 0.0.11675897 (hollow account linked to Tzer0 EVM key; completes on
// first use as fee payer). Creates the quest treasury (seller) account that
// x402 payments settle to. Testnet only. Keys never printed; seller key is
// stored 0600 in hidden_files (testnet-only throwaway).
import { Client, AccountId, PrivateKey, AccountCreateTransaction, Hbar } from '@hiero-ledger/sdk';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const PAYER_ID = '0.0.11675897';
const EXPECTED_EVM = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const MIRROR = 'https://testnet.mirrornode.hedera.com';
const STATE_DIR = new URL('../../hidden_files/day1/', import.meta.url).pathname;
const SELLER_FILE = `${STATE_DIR}hedera-seller.json`;
const RESULT_FILE = `${STATE_DIR}hedera-result.json`;
const acctLink = (id) => `https://hashscan.io/testnet/account/${id}`;
const txLink = (id) => `https://hashscan.io/testnet/transaction/${id}`;

mkdirSync(STATE_DIR, { recursive: true });

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const payerKey = PrivateKey.fromStringECDSA(ethWallet.privateKey);

async function mirrorAccount(id) {
  let lastErr;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(`${MIRROR}/api/v1/accounts/${id}`);
      if (!r.ok) throw new Error(`Mirror account ${id}: HTTP ${r.status}`);
      return await r.json();
    } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  throw lastErr;
}

const before = await mirrorAccount(PAYER_ID);
console.log(`Payer ${PAYER_ID} before: balance=${before.balance.balance} tinybar key=${before.key ? 'set' : 'null (hollow)'} evm=${before.evm_address} ${acctLink(PAYER_ID)}`);
if (before.evm_address.toLowerCase() !== EXPECTED_EVM.toLowerCase()) throw new Error('Payer EVM address mismatch vs Tzer0');

const client = Client.forTestnet().setOperator(AccountId.fromString(PAYER_ID), payerKey);
console.log(`Payer balance via mirror: ${before.balance.balance} tinybar`);

const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : {};
result.payer = PAYER_ID;
result.payerHashscan = acctLink(PAYER_ID);

if (existsSync(SELLER_FILE)) {
  const s = JSON.parse(readFileSync(SELLER_FILE, 'utf8'));
  console.log(`Seller already exists: ${s.accountId} ${acctLink(s.accountId)}`);
  result.seller = s.accountId;
} else {
  const sellerKey = PrivateKey.generateED25519();
  console.log(`Creating seller treasury account, initial 1 HBAR from ${PAYER_ID} (this completes the hollow payer)...`);
  const tx = await new AccountCreateTransaction()
    .setKey(sellerKey.publicKey)
    .setInitialBalance(new Hbar(1))
    .setAccountMemo('Sellsword quest treasury (testnet)')
    .execute(client);
  const receipt = await tx.getReceipt(client);
  const sellerId = receipt.accountId.toString();
  const txId = tx.transactionId.toString();
  console.log(`Seller created: ${sellerId} tx ${txId} ${txLink(txId)}`);
  writeFileSync(SELLER_FILE, JSON.stringify({ accountId: sellerId, privateKey: sellerKey.toString(), publicKey: sellerKey.publicKey.toString(), createTxId: txId }, null, 2), { mode: 0o600 });
  result.seller = sellerId;
  result.sellerCreateTxId = txId;
  result.sellerCreateTxHashscan = txLink(txId);
}
result.sellerHashscan = acctLink(result.seller);

await new Promise((r) => setTimeout(r, 4000));
const payerAfter = await mirrorAccount(PAYER_ID);
const sellerAfter = await mirrorAccount(result.seller);
console.log(`Payer after: balance=${payerAfter.balance.balance} tinybar key=${payerAfter.key ? 'set (hollow completed)' : 'still null'}`);
console.log(`Seller after: balance=${sellerAfter.balance.balance} tinybar key=${sellerAfter.key ? 'set' : 'null'}`);
result.payerBalanceTinybar = payerAfter.balance.balance;
result.payerKeySet = Boolean(payerAfter.key);
result.sellerBalanceTinybar = sellerAfter.balance.balance;
writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));
console.log(`HEDERA SETUP DONE payer=${PAYER_ID} seller=${result.seller}`);
console.log(`RESULT ${JSON.stringify(result)}`);
client.close();
