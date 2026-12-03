// Sellsword Day 1 — register sellsword.eth on Sepolia (ENSv2 ETHRegistrar).
// Testnet only. Every write is simulated first (eth_call) and stops on failure.
// Flow: mint MockUSDC -> approve exact -> commit -> wait 65s -> register ->
// set addr + text records on PublicResolverV2 -> verify ownership + resolution.
// Resume-safe: commit state is saved before the wait; re-running reuses it.
import { createPublicClient, createWalletClient, http, formatUnits, namehash, parseUnits, zeroAddress, zeroHash } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const ETH_REGISTRAR = '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3';
const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4';
const MOCK_USDC = '0x240b0316df57887dbbe58b586508b19e633a14aa';
const PUBLIC_RESOLVER_V2 = '0xdc4a563d00f5c3012b699794eb9e13a561be386f';
const EXPECTED = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const LABEL = 'sellsword';
const DURATION = 365n * 24n * 3600n; // 1 year
const STATE_DIR = new URL('../../hidden_files/day1/', import.meta.url).pathname;
const STATE_FILE = `${STATE_DIR}ens-register-state.json`;
const RESULT_FILE = `${STATE_DIR}ens-result.json`;
const scan = (h) => `https://sepolia.etherscan.io/tx/${h}`;

const registrarAbi = [
  { type: 'function', name: 'isAvailable', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'getRegisterPrice', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }, { name: 'duration', type: 'uint64' }, { name: 'paymentToken', type: 'address' }], outputs: [{ name: 'base', type: 'uint256' }, { name: 'premium', type: 'uint256' }] },
  { type: 'function', name: 'makeCommitment', stateMutability: 'pure', inputs: [{ name: 'label', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'secret', type: 'bytes32' }, { name: 'subregistry', type: 'address' }, { name: 'resolver', type: 'address' }, { name: 'duration', type: 'uint64' }, { name: 'referrer', type: 'bytes32' }], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'commit', stateMutability: 'nonpayable', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'commitmentAt', stateMutability: 'view', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [{ name: 'commitTime', type: 'uint64' }] },
  { type: 'function', name: 'register', stateMutability: 'nonpayable', inputs: [{ name: 'label', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'secret', type: 'bytes32' }, { name: 'subregistry', type: 'address' }, { name: 'resolver', type: 'address' }, { name: 'duration', type: 'uint64' }, { name: 'paymentToken', type: 'address' }, { name: 'referrer', type: 'bytes32' }], outputs: [{ name: 'tokenId', type: 'uint256' }] },
];
const erc20Abi = [
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }], outputs: [{ type: 'uint256' }] },
];
const registryAbi = [
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'getExpiry', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'uint64' }] },
];
const resolverAbi = [
  { type: 'function', name: 'setAddr', stateMutability: 'nonpayable', inputs: [{ name: 'node', type: 'bytes32' }, { name: 'a', type: 'address' }], outputs: [] },
  { type: 'function', name: 'setText', stateMutability: 'nonpayable', inputs: [{ name: 'node', type: 'bytes32' }, { name: 'key', type: 'string' }, { name: 'value', type: 'string' }], outputs: [] },
  { type: 'function', name: 'addr', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'text', stateMutability: 'view', inputs: [{ name: 'node', type: 'bytes32' }, { name: 'key', type: 'string' }], outputs: [{ type: 'string' }] },
];

mkdirSync(STATE_DIR, { recursive: true });

// --- load signer (key stays in memory, never printed) ---
const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const account = privateKeyToAccount(ethWallet.privateKey);
const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC, { timeout: 30000 }) });
const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC, { timeout: 30000 }) });
const chainId = await publicClient.getChainId();
if (chainId !== 11155111) throw new Error(`Chain guard: expected Sepolia 11155111, got ${chainId}`);
console.log(`Signer ${EXPECTED} on Sepolia (11155111) — testnet only, Base Sepolia untouched`);

const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : {};
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));

async function sendSimulated(label, req) {
  const { request, result: simResult } = await publicClient.simulateContract({ account, ...req });
  console.log(`SIM OK: ${label}`);
  const hash = await walletClient.writeContract(request);
  console.log(`SENT: ${label} ${scan(hash)}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (receipt.status !== 'success') throw new Error(`${label} reverted on-chain: ${hash}`);
  console.log(`CONFIRMED: ${label} block ${receipt.blockNumber} gas ${receipt.gasUsed}`);
  return { hash, receipt, simResult };
}

// --- availability + price ---
const available = await publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'isAvailable', args: [LABEL] });
console.log(`${LABEL}.eth available: ${available}`);
if (!available && !result.registerTx) throw new Error('Name not available and no prior registration in state — stop, do not guess.');

if (!result.registerTx) {
  const [base, premium] = await publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'getRegisterPrice', args: [LABEL, DURATION, MOCK_USDC] });
  const price = base + premium;
  console.log(`Price 1y: ${formatUnits(price, 6)} MockUSDC (base ${formatUnits(base, 6)} + premium ${formatUnits(premium, 6)})`);

  // mint MockUSDC if needed (public test faucet mint)
  let bal = await publicClient.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [EXPECTED] });
  if (bal < price) {
    const mintAmt = parseUnits('20', 6);
    const r = await sendSimulated(`mint 20 MockUSDC -> ${EXPECTED}`, { address: MOCK_USDC, abi: erc20Abi, functionName: 'mint', args: [EXPECTED, mintAmt] });
    result.mintTx = r.hash; save();
    bal = await publicClient.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: 'balanceOf', args: [EXPECTED] });
  }
  console.log(`MockUSDC balance: ${formatUnits(bal, 6)}`);

  // exact approve: price + 0.01 buffer for oracle drift, cleaned to 0 after register
  const approveAmt = price + parseUnits('0.01', 6);
  const allowance = await publicClient.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: 'allowance', args: [EXPECTED, ETH_REGISTRAR] });
  if (allowance < approveAmt) {
    const r = await sendSimulated(`approve ETHRegistrar ${formatUnits(approveAmt, 6)} MockUSDC (exact)`, { address: MOCK_USDC, abi: erc20Abi, functionName: 'approve', args: [ETH_REGISTRAR, approveAmt] });
    result.approveTx = r.hash; save();
  }

  // commit (resume-safe)
  let state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : null;
  if (!state) {
    const secret = `0x${randomBytes(32).toString('hex')}`;
    const commitment = await publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'makeCommitment', args: [LABEL, EXPECTED, secret, zeroAddress, PUBLIC_RESOLVER_V2, DURATION, zeroHash] });
    const r = await sendSimulated('commit sellsword.eth registration', { address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'commit', args: [commitment] });
    state = { secret, commitment, commitTx: r.hash, commitBlock: r.receipt.blockNumber.toString() };
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
    result.commitTx = r.hash; save();
  } else {
    console.log(`Resuming from saved commitment ${state.commitment} (commit tx ${state.commitTx})`);
  }

  const commitTime = await publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'commitmentAt', args: [state.commitment] });
  const now = BigInt(Math.floor(Date.now() / 1000));
  const waitS = Number(commitTime + 65n - now);
  if (waitS > 0) { console.log(`Waiting ${waitS}s for commitment age (min 60s)...`); await new Promise((r) => setTimeout(r, waitS * 1000)); }

  // re-quote + top up allowance exactly if drifted
  const [b2, p2] = await publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'getRegisterPrice', args: [LABEL, DURATION, MOCK_USDC] });
  const price2 = b2 + p2;
  const allow2 = await publicClient.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: 'allowance', args: [EXPECTED, ETH_REGISTRAR] });
  if (allow2 < price2) {
    const r = await sendSimulated(`approve top-up to ${formatUnits(price2, 6)} MockUSDC`, { address: MOCK_USDC, abi: erc20Abi, functionName: 'approve', args: [ETH_REGISTRAR, price2] });
    result.approveTopupTx = r.hash; save();
  }

  const reg = await sendSimulated(`register ${LABEL}.eth 1y, owner ${EXPECTED}, resolver PublicResolverV2, pay ${formatUnits(price2, 6)} MockUSDC`, {
    address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'register',
    args: [LABEL, EXPECTED, state.secret, zeroAddress, PUBLIC_RESOLVER_V2, DURATION, MOCK_USDC, zeroHash],
  });
  result.registerTx = reg.hash;
  result.tokenId = reg.simResult.toString();
  result.paidMockUsdc = formatUnits(price2, 6);
  save();
  console.log(`Registered tokenId ${result.tokenId}`);

  // clean allowance back to 0
  const allowAfter = await publicClient.readContract({ address: MOCK_USDC, abi: erc20Abi, functionName: 'allowance', args: [EXPECTED, ETH_REGISTRAR] });
  if (allowAfter > 0n) {
    const r = await sendSimulated('approve ETHRegistrar 0 (cleanup)', { address: MOCK_USDC, abi: erc20Abi, functionName: 'approve', args: [ETH_REGISTRAR, 0n] });
    result.approveCleanupTx = r.hash; save();
  }
}

// --- records: addr + text on PublicResolverV2 ---
const node = namehash(`${LABEL}.eth`);
if (!result.setAddrTx) {
  const r = await sendSimulated(`setAddr ${LABEL}.eth -> ${EXPECTED}`, { address: PUBLIC_RESOLVER_V2, abi: resolverAbi, functionName: 'setAddr', args: [node, EXPECTED] });
  result.setAddrTx = r.hash; save();
}
if (!result.setTextTx) {
  const r = await sendSimulated(`setText ${LABEL}.eth description`, { address: PUBLIC_RESOLVER_V2, abi: resolverAbi, functionName: 'setText', args: [node, 'description', 'Sellsword — Mercenary Agent RPG. Hire an agent. Pay per quest. Keep the loot. ETHGlobal Agentic Markets (testnet).'] });
  result.setTextTx = r.hash; save();
}

// --- verify ---
const tokenId = BigInt(result.tokenId);
const [owner, expiry, resolved, desc, availAfter] = await Promise.all([
  publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'ownerOf', args: [tokenId] }),
  publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getExpiry', args: [tokenId] }),
  publicClient.readContract({ address: PUBLIC_RESOLVER_V2, abi: resolverAbi, functionName: 'addr', args: [node] }),
  publicClient.readContract({ address: PUBLIC_RESOLVER_V2, abi: resolverAbi, functionName: 'text', args: [node, 'description'] }),
  publicClient.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'isAvailable', args: [LABEL] }),
]);
console.log(`VERIFY owner=${owner} expiry=${new Date(Number(expiry) * 1000).toISOString()} addr=${resolved} availableAfter=${availAfter}`);
console.log(`VERIFY text description="${desc}"`);
if (owner.toLowerCase() !== EXPECTED.toLowerCase()) throw new Error('Owner mismatch after register');
result.owner = owner; result.expiry = new Date(Number(expiry) * 1000).toISOString();
result.name = `${LABEL}.eth`; result.resolver = PUBLIC_RESOLVER_V2; result.registry = ETH_REGISTRY; result.registrar = ETH_REGISTRAR;
save();
console.log(`ENS DONE ${LABEL}.eth register ${scan(result.registerTx)}`);
console.log(`RESULT ${JSON.stringify(result)}`);
