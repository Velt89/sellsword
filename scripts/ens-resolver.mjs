// Sellsword Day 1 (cont.) — deploy a PermissionedResolver for sellsword.eth,
// point the name at it, and set addr + description records.
// PublicResolverV2 rejects writes for ENSv2 names (its canModifyName checks
// the v1 registry), so v2 names need their own resolver instance.
// Testnet only; every write simulated first.
import { createPublicClient, createWalletClient, http, encodeFunctionData, toHex, zeroAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize, packetToBytes } from 'viem/ens';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const VERIFIABLE_FACTORY = '0xda70306c98e97ece36f997a21368e53298572991';
const PERMISSIONED_RESOLVER_IMPL = '0x115eb53f0c60696633855f90b138178fb40b2b2c';
const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4';
const EXPECTED = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const NAME = 'sellsword.eth';
const SALT = 20261203n;
const STATE_DIR = new URL('../../hidden_files/day1/', import.meta.url).pathname;
const ENS_RESULT = `${STATE_DIR}ens-result.json`;
const RESULT_FILE = `${STATE_DIR}ens-resolver-result.json`;
const scan = (h) => `https://sepolia.etherscan.io/tx/${h}`;

// EAC resolver roles (ENSv2 docs): regular bits + admin twins at <<128.
const ROLES = (1n << 0n) | (1n << 4n) | (1n << 8n) | (1n << 12n) | (1n << 16n) | (1n << 20n) | (1n << 24n) | (1n << 28n) | (1n << 120n) | (1n << 124n);
const ALL_ROLES = ROLES | (ROLES << 128n);

const factoryAbi = [
  { type: 'function', name: 'deployProxy', stateMutability: 'nonpayable', inputs: [{ name: 'implementation', type: 'address' }, { name: 'salt', type: 'uint256' }, { name: 'data', type: 'bytes' }], outputs: [{ name: 'proxy', type: 'address' }] },
  { type: 'function', name: 'predictProxyAddress', stateMutability: 'view', inputs: [{ name: 'deployer', type: 'address' }, { name: 'salt', type: 'uint256' }], outputs: [{ name: 'proxy', type: 'address' }] },
  { type: 'function', name: 'verifyContract', stateMutability: 'view', inputs: [{ name: 'proxy', type: 'address' }], outputs: [{ name: 'implementation', type: 'address' }] },
];
const resolverAbi = [
  { type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'grants', type: 'tuple[]', components: [{ name: 'account', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }] }, { name: 'calls', type: 'bytes[]' }], outputs: [] },
  { type: 'function', name: 'setAddress', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'coinType', type: 'uint256' }, { name: 'addressBytes', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'setText', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'key', type: 'string' }, { name: 'value', type: 'string' }], outputs: [] },
  { type: 'function', name: 'hasRootRoles', stateMutability: 'view', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ type: 'bool' }] },
];
const registryAbi = [
  { type: 'function', name: 'setResolver', stateMutability: 'nonpayable', inputs: [{ name: 'tokenId', type: 'uint256' }, { name: 'resolver', type: 'address' }], outputs: [] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'getExpiry', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ type: 'uint64' }] },
];

mkdirSync(STATE_DIR, { recursive: true });
const ensResult = JSON.parse(readFileSync(ENS_RESULT, 'utf8'));
const tokenId = BigInt(ensResult.tokenId);
console.log(`${NAME} tokenId ${tokenId} registerTx ${ensResult.registerTx}`);

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== EXPECTED.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const account = privateKeyToAccount(ethWallet.privateKey);
const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC, { timeout: 30000 }) });
const walletClient = createWalletClient({ account, chain: sepolia, transport: http(RPC, { timeout: 30000 }) });
if ((await publicClient.getChainId()) !== 11155111) throw new Error('Chain guard: not Sepolia');

const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : {};
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));

async function sendSimulated(label, req) {
  const { request, result: simResult } = await publicClient.simulateContract({ account, ...req });
  console.log(`SIM OK: ${label}`);
  const hash = await walletClient.writeContract(request);
  console.log(`SENT: ${label} ${scan(hash)}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180000 });
  if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
  console.log(`CONFIRMED: ${label} block ${receipt.blockNumber} gas ${receipt.gasUsed}`);
  return { hash, receipt, simResult };
}

// owner sanity
const owner = await publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'ownerOf', args: [tokenId] });
console.log(`Registry ownerOf: ${owner}`);
if (owner.toLowerCase() !== EXPECTED.toLowerCase()) throw new Error('Not the name owner — stop.');

// deploy resolver proxy (deterministic; reuse if already deployed)
const dnsName = toHex(packetToBytes(normalize(NAME)));
const predicted = await publicClient.readContract({ address: VERIFIABLE_FACTORY, abi: factoryAbi, functionName: 'predictProxyAddress', args: [EXPECTED, SALT] });
console.log(`Predicted resolver proxy: ${predicted}`);
const existingCode = await publicClient.getCode({ address: predicted });
let resolver = predicted;
if (!existingCode || existingCode === '0x') {
  const initData = encodeFunctionData({
    abi: resolverAbi, functionName: 'initialize',
    args: [
      [{ account: EXPECTED, roleBitmap: ALL_ROLES }],
      [
        encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dnsName, 60n, EXPECTED] }),
        encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dnsName, 'description', 'Sellsword — Mercenary Agent RPG. Hire an agent. Pay per quest. Keep the loot. ETHGlobal Agentic Markets (testnet).'] }),
        encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dnsName, 'url', 'https://github.com/Velt89/sellsword'] }),
      ],
    ],
  });
  const dep = await sendSimulated(`deploy PermissionedResolver proxy (impl ${PERMISSIONED_RESOLVER_IMPL})`, { address: VERIFIABLE_FACTORY, abi: factoryAbi, functionName: 'deployProxy', args: [PERMISSIONED_RESOLVER_IMPL, SALT, initData] });
  resolver = dep.simResult;
  result.deployTx = dep.hash;
  console.log(`Resolver deployed: ${resolver}`);
} else {
  console.log(`Resolver proxy already deployed at ${predicted} — reusing`);
}
result.resolver = resolver; save();
const impl = await publicClient.readContract({ address: VERIFIABLE_FACTORY, abi: factoryAbi, functionName: 'verifyContract', args: [resolver] });
console.log(`verifyContract -> impl ${impl}`);
const hasRoles = await publicClient.readContract({ address: resolver, abi: resolverAbi, functionName: 'hasRootRoles', args: [ALL_ROLES, EXPECTED] });
console.log(`Owner holds all root roles: ${hasRoles}`);

// point name at resolver
if (!result.setResolverTx) {
  const r = await sendSimulated(`ETHRegistry.setResolver ${NAME} -> ${resolver}`, { address: ETH_REGISTRY, abi: registryAbi, functionName: 'setResolver', args: [tokenId, resolver] });
  result.setResolverTx = r.hash; save();
}

// verify resolution through the Universal Resolver (viem ENS helpers)
await new Promise((r) => setTimeout(r, 3000));
const [addr, desc, url, expiry] = await Promise.all([
  publicClient.getEnsAddress({ name: NAME }).catch((e) => `ERR ${e.shortMessage || e.message}`),
  publicClient.getEnsText({ name: NAME, key: 'description' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
  publicClient.getEnsText({ name: NAME, key: 'url' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
  publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getExpiry', args: [tokenId] }),
]);
console.log(`RESOLVE addr=${addr}`);
console.log(`RESOLVE description=${desc}`);
console.log(`RESOLVE url=${url}`);
console.log(`Expiry: ${new Date(Number(expiry) * 1000).toISOString()}`);
result.resolvedAddr = addr; result.resolvedDescription = desc; result.resolvedUrl = url;
result.expiry = new Date(Number(expiry) * 1000).toISOString();
result.name = NAME; result.tokenId = tokenId.toString(); result.owner = owner;
save();
if (typeof addr !== 'string' || addr.toLowerCase() !== EXPECTED.toLowerCase()) throw new Error(`Resolution check failed: addr=${addr}`);
console.log(`ENS RESOLVER DONE ${NAME} -> ${resolver} setResolver ${scan(result.setResolverTx)}`);
