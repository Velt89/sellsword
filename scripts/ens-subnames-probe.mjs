// Sellsword Day 2 — ENSv2 read-only probe for subname setup.
// Checks: sellsword.eth state, existing subregistry, predicted UserRegistry
// proxy, and which initialize() signature the live Sepolia UserRegistryImpl
// exposes (docs table vs main-branch deployments file disagree).
import { createPublicClient, http, encodeFunctionData, keccak256, encodeAbiParameters, stringToHex, namehash, toHex } from 'viem';
import { sepolia } from 'viem/chains';

const RPCS = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co', 'https://eth-sepolia.api.onfinality.io/public'];
const ETH_REGISTRY = '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4';
const FACTORY = '0xda70306c98e97ece36f997a21368e53298572991';
const IMPL_DOCS = '0x9bd8a88719068d09ecee662f36c0e3856708366a';
const IMPL_MAIN = '0x840fa461059862ea466a711e8c98c8de732061c0';
const RESOLVER = '0x3C9e057BdbfeC63b8c291d21125246D161a59D18';
const OWNER = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const LABEL = 'sellsword';

const registryAbi = [
  { type: 'function', name: 'getState', stateMutability: 'view', inputs: [{ name: 'anyId', type: 'uint256' }], outputs: [{ name: 'state', type: 'tuple', components: [{ name: 'status', type: 'uint8' }, { name: 'expiry', type: 'uint64' }, { name: 'latestOwner', type: 'address' }, { name: 'tokenId', type: 'uint256' }, { name: 'resource', type: 'uint256' }] }] },
  { type: 'function', name: 'getSubregistry', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'getResolver', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'address' }] },
  { type: 'function', name: 'findTokenId', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'getExpiry', stateMutability: 'view', inputs: [{ name: 'anyId', type: 'uint256' }], outputs: [{ name: '', type: 'uint64' }] },
  { type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ name: '', type: 'address' }] },
];
const factoryAbi = [
  { type: 'function', name: 'predictProxyAddress', stateMutability: 'view', inputs: [{ name: 'deployer', type: 'address' }, { name: 'salt', type: 'uint256' }], outputs: [{ name: 'proxy', type: 'address' }] },
  { type: 'function', name: 'verifyContract', stateMutability: 'view', inputs: [{ name: 'proxy', type: 'address' }], outputs: [{ name: 'implementation', type: 'address' }] },
];

let client;
for (const rpc of RPCS) {
  try {
    client = createPublicClient({ chain: sepolia, transport: http(rpc, { timeout: 20000 }) });
    console.log(`RPC ${rpc} block ${await client.getBlockNumber()}`);
    break;
  } catch (e) { console.error(`RPC ${rpc} failed: ${e.shortMessage || e.message}`); }
}

const labelHash = BigInt(keccak256(toHex(LABEL)));
const state = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getState', args: [labelHash] });
console.log(`sellsword.eth state: status=${state.status} (2=REGISTERED) expiry=${state.expiry} (${new Date(Number(state.expiry) * 1000).toISOString()}) latestOwner=${state.latestOwner} tokenId=${state.tokenId}`);
const [subreg, resolver, tokenId] = await Promise.all([
  client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getSubregistry', args: [LABEL] }),
  client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getResolver', args: [LABEL] }),
  client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'findTokenId', args: [LABEL] }),
]);
console.log(`getSubregistry(sellsword) = ${subreg}`);
console.log(`getResolver(sellsword) = ${resolver} (expected ${RESOLVER})`);
console.log(`findTokenId = ${tokenId}`);

// Predicted UserRegistry proxy (standard salt scheme)
const salt = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }], [keccak256(stringToHex('UserRegistry')), namehash('sellsword.eth'), 0n])));
const predicted = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'predictProxyAddress', args: [OWNER, salt] });
console.log(`UserRegistry salt=${salt}`);
console.log(`Predicted proxy: ${predicted}`);
const code = await client.getCode({ address: predicted });
console.log(`Predicted proxy code: ${code && code !== '0x' ? `EXISTS (${(code.length - 2) / 2} bytes)` : 'none (not deployed)'}`);
if (code && code !== '0x') {
  const impl = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'verifyContract', args: [predicted] });
  console.log(`verifyContract -> impl ${impl}`);
}

// Which impl is live? code presence + initialize selector behaviour on the impl itself.
// Impls disable initializers: a matching initialize selector reverts InvalidInitialization (0xf92ee8a9),
// an unknown selector reverts with no data (no fallback).
const initVariants = [
  ['initialize(address,uint256)', [{ type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'rootAccount', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }], outputs: [] }], [OWNER, 1n]],
  ['initialize((address,uint256)[])', [{ type: 'function', name: 'initialize', stateMutability: 'nonpayable', inputs: [{ name: 'grants', type: 'tuple[]', components: [{ name: 'account', type: 'address' }, { name: 'roleBitmap', type: 'uint256' }] }], outputs: [] }], [[{ account: OWNER, roleBitmap: 1n }]]],
];
for (const [name, addr] of [['docs-table impl', IMPL_DOCS], ['main-branch impl', IMPL_MAIN]]) {
  const c = await client.getCode({ address: addr });
  console.log(`\n${name} ${addr}: code ${c && c !== '0x' ? `${(c.length - 2) / 2} bytes` : 'NONE'}`);
  if (!c || c === '0x') continue;
  for (const [sig, abi, args] of initVariants) {
    const data = encodeFunctionData({ abi, functionName: 'initialize', args });
    try {
      const r = await client.call({ to: addr, data });
      console.log(`  ${sig}: call returned ${r.data} (unexpected success)`);
    } catch (e) {
      const raw = e.cause?.data || e.data || '';
      console.log(`  ${sig}: reverted data=${raw || '(empty)'} ${String(raw).startsWith('0xf92ee8a9') ? '=> InvalidInitialization: SELECTOR MATCHES' : ''}`);
    }
  }
}

// Current resolution of the three subnames (expect null before setup)
for (const n of ['kira.sellsword.eth', 'bruk.sellsword.eth', 'pip.sellsword.eth']) {
  const a = await client.getEnsAddress({ name: n }).catch((e) => `ERR ${e.shortMessage || e.message}`);
  console.log(`${n} addr -> ${a}`);
}
console.log('PROBE DONE');
