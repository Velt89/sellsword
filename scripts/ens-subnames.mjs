// Sellsword Day 2 — ENS subnames kira/bruk/pip.sellsword.eth (Sepolia, ENSv2).
// Deploys a UserRegistry subregistry via VerifiableFactory, links it both ways
// (setSubregistry on ETHRegistry + setParent on the UserRegistry), registers
// the three mercenary labels with the Day 1 PermissionedResolver, and writes
// their identity/stat text records. Every write is simulated first; the script
// is idempotent (on-chain state checks skip completed steps).
// Live Sepolia UserRegistryImpl (0x9bd8…) takes initialize((address,uint256)[])
// — verified by deployProxy simulation; the main-branch impl is a different
// deployment set and is NOT used.
import { createPublicClient, createWalletClient, http, encodeFunctionData, keccak256, encodeAbiParameters, stringToHex, namehash, toHex, zeroAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { normalize, packetToBytes } from 'viem/ens';
import { Wallet } from 'ethers';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co', 'https://eth-sepolia.api.onfinality.io/public'];
const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991';
const USER_REGISTRY_IMPL = '0x9bd8a88719068d09ecee662f36c0e3856708366a';
const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4';
const RESOLVER = '0x3C9e057BdbfeC63b8c291d21125246D161a59D18';
const OWNER = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const PARENT_LABEL = 'sellsword';
const PARENT_NAME = 'sellsword.eth';
const STATE_DIR = new URL('../../hidden_files/day2/', import.meta.url).pathname;
const RESULT_FILE = `${STATE_DIR}ens-subnames-result.json`;
const scan = (h) => `https://sepolia.etherscan.io/tx/${h}`;

// EAC: every nybble role + admin twin (docs example bitmap for registry init).
const ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n;
// RegistryRolesLib (live values): SET_SUBREGISTRY 1<<20, SET_RESOLVER 1<<24,
// admin twins <<128, CAN_TRANSFER_ADMIN (1<<28)<<128.
const REGISTRATION_BITMAP = (1n << 20n) | (1n << 148n) | (1n << 24n) | (1n << 152n) | (1n << 156n);

const MERCS = [
  { label: 'kira', name: 'Kira', class: 'Scout', power: '42', speed: '78', armor: '35', price_hbar: '0.5', best_quest: 'Signal Hunt' },
  { label: 'bruk', name: 'Bruk', class: 'Bruiser', power: '82', speed: '30', armor: '70', price_hbar: '1', best_quest: 'Guard Vault' },
  { label: 'pip', name: 'Pip', class: 'Trader', power: '55', speed: '60', armor: '50', price_hbar: '0.75', best_quest: 'Arbitrage Run' },
];

const factoryAbi = [
  { type: 'function', name: 'deployProxy', stateMutability: 'nonpayable', inputs: [{ name: 'implementation', type: 'address' }, { name: 'salt', type: 'uint256' }, { name: 'data', type: 'bytes' }], outputs: [{ name: 'proxy', type: 'address' }] },
  { type: 'function', name: 'predictProxyAddress', stateMutability: 'view', inputs: [{ name: 'deployer', type: 'address' }, { name: 'salt', type: 'uint256' }], outputs: [{ name: 'proxy', type: 'address' }] },
  { type: 'function', name: 'verifyContract', stateMutability: 'view', inputs: [{ name: 'proxy', type: 'address' }], outputs: [{ name: 'implementation', type: 'address' }] },
];
const registryInitAbi = [
  { type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'grants', type: 'tuple[]', components: [{ name: 'account', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }] }], outputs: [] },
];
const registryAbi = [
  { type: 'function', name: 'getState', stateMutability: 'view', inputs: [{ name: 'anyId', type: 'uint256' }], outputs: [{ name: 'state', type: 'tuple', components: [{ name: 'status', type: 'uint8' }, { name: 'expiry', type: 'uint64' }, { name: 'latestOwner', type: 'address' }, { name: 'tokenId', type: 'uint256' }, { name: 'resource', type: 'uint256' }] }] },
  { type: 'function', name: 'getSubregistry', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'getResolver', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'getParent', stateMutability: 'view', inputs: [], outputs: [{ name: 'parent', type: 'address' }, { name: 'label', type: 'string' }] },
  { type: 'function', name: 'findTokenId', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'setSubregistry', stateMutability: 'nonpayable', inputs: [{ name: 'anyId', type: 'uint256' }, { name: 'registry', type: 'address' }], outputs: [] },
  { type: 'function', name: 'setParent', stateMutability: 'nonpayable', inputs: [{ name: 'parent', type: 'address' }, { name: 'label', type: 'string' }], outputs: [] },
  { type: 'function', name: 'register', stateMutability: 'nonpayable', inputs: [{ name: 'label', type: 'string' }, { name: 'owner', type: 'address' }, { name: 'registry', type: 'address' }, { name: 'resolver', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }, { name: 'expiry', type: 'uint64' }], outputs: [{ name: 'tokenId', type: 'uint256' }] },
  { type: 'function', name: 'hasRootRoles', stateMutability: 'view', inputs: [{ name: 'roleBitmap', type: 'uint256' }, { name: 'account', type: 'address' }], outputs: [{ name: '', type: 'bool' }] },
];
const resolverAbi = [
  { type: 'function', name: 'setAddress', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'coinType', type: 'uint256' }, { name: 'addressBytes', type: 'bytes' }], outputs: [] },
  { type: 'function', name: 'setText', stateMutability: 'nonpayable', inputs: [{ name: 'name', type: 'bytes' }, { name: 'key', type: 'string' }, { name: 'value', type: 'string' }], outputs: [] },
  { type: 'function', name: 'multicall', stateMutability: 'nonpayable', inputs: [{ name: 'data', type: 'bytes[]' }], outputs: [{ name: 'results', type: 'bytes[]' }] },
];

mkdirSync(STATE_DIR, { recursive: true });
const result = existsSync(RESULT_FILE) ? JSON.parse(readFileSync(RESULT_FILE, 'utf8')) : { mercs: {} };
const save = () => writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2));

const ksJson = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/evm-keystore-v3.json', 'utf8');
const pass = readFileSync('/home/hatch/workspace/tzer0-wallet/backup-2026-11-11/passphrase.txt', 'utf8').trim();
const ethWallet = await Wallet.fromEncryptedJson(ksJson, pass);
if (ethWallet.address.toLowerCase() !== OWNER.toLowerCase()) throw new Error(`Signer mismatch: ${ethWallet.address}`);
const account = privateKeyToAccount(ethWallet.privateKey);

let publicClient, walletClient;
for (const rpc of RPCS) {
  try {
    publicClient = createPublicClient({ chain: sepolia, transport: http(rpc, { timeout: 30000 }) });
    if ((await publicClient.getChainId()) !== 11155111) throw new Error('not Sepolia');
    walletClient = createWalletClient({ account, chain: sepolia, transport: http(rpc, { timeout: 30000 }) });
    console.log(`RPC: ${rpc} block ${await publicClient.getBlockNumber()}`);
    break;
  } catch (e) { console.error(`RPC ${rpc} failed: ${e.shortMessage || e.message}`); }
}
if (!publicClient) throw new Error('All Sepolia RPCs failed');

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

// Parent state
const parentLabelHash = BigInt(keccak256(toHex(PARENT_LABEL)));
const parentState = await publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getState', args: [parentLabelHash] });
console.log(`Parent ${PARENT_NAME}: status=${parentState.status} expiry=${parentState.expiry} owner=${parentState.latestOwner} tokenId=${parentState.tokenId}`);
if (parentState.status !== 2) throw new Error('Parent name not REGISTERED');
if (parentState.latestOwner.toLowerCase() !== OWNER.toLowerCase()) throw new Error('Not parent owner — stop');
const parentExpiry = parentState.expiry;
result.parent = { name: PARENT_NAME, tokenId: parentState.tokenId.toString(), expiry: parentExpiry.toString(), owner: parentState.latestOwner };

// 1. Deploy UserRegistry proxy
const salt = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }], [keccak256(stringToHex('UserRegistry')), namehash(PARENT_NAME), 0n])));
const predicted = await publicClient.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'predictProxyAddress', args: [OWNER, salt] });
console.log(`Predicted UserRegistry proxy: ${predicted}`);
let userRegistry = predicted;
const existingCode = await publicClient.getCode({ address: predicted });
if (!existingCode || existingCode === '0x') {
  const initData = encodeFunctionData({ abi: registryInitAbi, functionName: 'initialize', args: [[{ account: OWNER, roleBitmap: ALL_ROLES }]] });
  const dep = await sendSimulated(`deploy UserRegistry proxy (impl ${USER_REGISTRY_IMPL})`, { address: FACTORY, abi: factoryAbi, functionName: 'deployProxy', args: [USER_REGISTRY_IMPL, salt, initData] });
  userRegistry = dep.simResult;
  result.userRegistryDeployTx = dep.hash;
  console.log(`UserRegistry deployed: ${userRegistry}`);
} else {
  console.log(`UserRegistry proxy already deployed at ${predicted} — reusing`);
}
result.userRegistry = userRegistry; result.userRegistryImpl = USER_REGISTRY_IMPL; result.userRegistrySalt = salt.toString(); save();
const impl = await publicClient.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'verifyContract', args: [userRegistry] });
console.log(`verifyContract -> impl ${impl}`);
if (impl.toLowerCase() !== USER_REGISTRY_IMPL.toLowerCase()) throw new Error(`Impl mismatch: ${impl}`);
const hasRoles = await publicClient.readContract({ address: userRegistry, abi: registryAbi, functionName: 'hasRootRoles', args: [ALL_ROLES, OWNER] });
console.log(`Owner holds all root roles on UserRegistry: ${hasRoles}`);
if (!hasRoles) throw new Error('Owner lacks root roles on UserRegistry — stop');

// 2. Link parent -> subregistry
const currentSub = await publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getSubregistry', args: [PARENT_LABEL] });
console.log(`Current subregistry for ${PARENT_NAME}: ${currentSub}`);
if (currentSub.toLowerCase() !== userRegistry.toLowerCase()) {
  const tokenId = await publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'findTokenId', args: [PARENT_LABEL] });
  const r = await sendSimulated(`ETHRegistry.setSubregistry ${PARENT_NAME} -> ${userRegistry}`, { address: ETH_REGISTRY, abi: registryAbi, functionName: 'setSubregistry', args: [tokenId, userRegistry] });
  result.setSubregistryTx = r.hash; save();
} else console.log('Subregistry already linked — skipping');

// 3. Link subregistry -> parent (canonical back-pointer)
const [curParent, curParentLabel] = await publicClient.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getParent' });
console.log(`UserRegistry getParent: ${curParent} label="${curParentLabel}"`);
if (curParent.toLowerCase() !== ETH_REGISTRY.toLowerCase() || curParentLabel !== PARENT_LABEL) {
  const r = await sendSimulated(`UserRegistry.setParent -> ${ETH_REGISTRY} "${PARENT_LABEL}"`, { address: userRegistry, abi: registryAbi, functionName: 'setParent', args: [ETH_REGISTRY, PARENT_LABEL] });
  result.setParentTx = r.hash; save();
} else console.log('Parent pointer already set — skipping');

// 4. Register mercenary labels
for (const merc of MERCS) {
  const lh = BigInt(keccak256(toHex(merc.label)));
  const st = await publicClient.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getState', args: [lh] });
  console.log(`${merc.label}: status=${st.status} tokenId=${st.tokenId} owner=${st.latestOwner}`);
  if (st.status !== 2) {
    const r = await sendSimulated(`register ${merc.label}.${PARENT_NAME} (resolver ${RESOLVER}, expiry ${parentExpiry})`, { address: userRegistry, abi: registryAbi, functionName: 'register', args: [merc.label, OWNER, zeroAddress, RESOLVER, REGISTRATION_BITMAP, parentExpiry] });
    result.mercs[merc.label] = { ...(result.mercs[merc.label] || {}), registerTx: r.hash, tokenId: r.simResult.toString() };
    save();
  } else {
    result.mercs[merc.label] = { ...(result.mercs[merc.label] || {}), tokenId: st.tokenId.toString() };
    save();
    console.log(`${merc.label} already REGISTERED — skipping`);
  }
  const st2 = await publicClient.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getState', args: [lh] });
  const res = await publicClient.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getResolver', args: [merc.label] });
  console.log(`${merc.label} post: status=${st2.status} owner=${st2.latestOwner} resolver=${res} tokenId=${st2.tokenId}`);
  if (st2.status !== 2 || res.toLowerCase() !== RESOLVER.toLowerCase()) throw new Error(`${merc.label} registration check failed`);
  result.mercs[merc.label].tokenId = st2.tokenId.toString();
  result.mercs[merc.label].expiry = st2.expiry.toString();
  save();
}

// 5. Records on the PermissionedResolver (multicall per mercenary, fallback: singles)
for (const merc of MERCS) {
  const full = `${merc.label}.${PARENT_NAME}`;
  const dns = toHex(packetToBytes(normalize(full)));
  const texts = {
    description: `${merc.name} the ${merc.class} — Sellsword mercenary agent. Hire per quest, pay via Hedera x402, keep the loot.`,
    class: merc.class, power: merc.power, speed: merc.speed, armor: merc.armor,
    price_hbar: merc.price_hbar, best_quest: merc.best_quest,
    wins: '0', losses: '0', status: 'Available',
    url: 'https://github.com/Velt89/sellsword',
  };
  // Idempotency: read current values through the Universal Resolver.
  const curAddr = await publicClient.getEnsAddress({ name: full }).catch(() => null);
  const calls = [];
  if (!curAddr || curAddr.toLowerCase() !== OWNER.toLowerCase()) {
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, OWNER] }));
  }
  for (const [k, v] of Object.entries(texts)) {
    const cur = await publicClient.getEnsText({ name: full, key: k }).catch(() => null);
    if (cur !== v) calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, k, v] }));
  }
  if (calls.length === 0) { console.log(`${full}: records already current — skipping`); continue; }
  console.log(`${full}: ${calls.length} record write(s) needed`);
  try {
    const r = await sendSimulated(`resolver.multicall ${full} (${calls.length} records)`, { address: RESOLVER, abi: resolverAbi, functionName: 'multicall', args: [calls] });
    result.mercs[merc.label].recordsTx = r.hash; save();
  } catch (e) {
    console.log(`multicall failed for ${full} (${e.shortMessage || e.message}) — falling back to single writes`);
    const txs = [];
    for (const data of calls) {
      const { request } = await publicClient.simulateContract({ account, address: RESOLVER, abi: resolverAbi, functionName: data.slice(0, 10) === encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, OWNER] }).slice(0, 10) ? 'setAddress' : 'setText', args: [] }).catch(() => ({ request: null }));
      void request;
      // Direct send of the pre-encoded call (simulated via eth_call first).
      await publicClient.call({ account: OWNER, to: RESOLVER, data });
      const hash = await walletClient.sendTransaction({ to: RESOLVER, data });
      const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180000 });
      if (receipt.status !== 'success') throw new Error(`record write reverted: ${hash}`);
      console.log(`CONFIRMED single record ${scan(hash)}`);
      txs.push(hash);
    }
    result.mercs[merc.label].recordsTxs = txs; save();
  }
}

// 6. Verify through the Universal Resolver
await new Promise((r) => setTimeout(r, 3000));
let allOk = true;
for (const merc of MERCS) {
  const full = `${merc.label}.${PARENT_NAME}`;
  const [addr, cls, status, wins, losses, price, resolverAddr] = await Promise.all([
    publicClient.getEnsAddress({ name: full }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsText({ name: full, key: 'class' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsText({ name: full, key: 'status' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsText({ name: full, key: 'wins' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsText({ name: full, key: 'losses' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsText({ name: full, key: 'price_hbar' }).catch((e) => `ERR ${e.shortMessage || e.message}`),
    publicClient.getEnsResolver({ name: full }).catch((e) => `ERR ${e.shortMessage || e.message}`),
  ]);
  console.log(`RESOLVE ${full}: addr=${addr} class=${cls} status=${status} wins=${wins} losses=${losses} price_hbar=${price} resolver=${resolverAddr}`);
  const ok = typeof addr === 'string' && addr.toLowerCase() === OWNER.toLowerCase() && cls === merc.class && status === 'Available' && wins === '0' && losses === '0' && price === merc.price_hbar;
  if (!ok) allOk = false;
  result.mercs[merc.label].resolved = { addr, class: cls, status, wins, losses, price_hbar: price, resolver: resolverAddr, ok };
  result.mercs[merc.label].name = full;
  save();
}
result.resolver = RESOLVER;
result.verifiedAt = new Date().toISOString();
save();
if (!allOk) throw new Error('Universal Resolver verification failed for at least one mercenary — see log');
console.log(`ENS SUBNAMES DONE userRegistry=${userRegistry}`);
console.log(`RESULT ${JSON.stringify(result)}`);
