// Sellsword Day 1 — ENS Sepolia (ENSv2) read-only probe.
// Reads only: availability, price, commitment ages, MockUSDC state. No signing.
import { createPublicClient, http, formatUnits } from 'viem';
import { sepolia } from 'viem/chains';

const RPCS = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
  'https://eth-sepolia.api.onfinality.io/public',
];
const ETH_REGISTRAR = '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3';
const MOCK_USDC = '0x240b0316df57887dbbe58b586508b19e633a14aa';
const MOCK_DAI = '0xf6fac8a58a0be13b9197f27c41b73162fe32572b';
const WALLET = '0x2d3162d14163E779B444D3362F73Aa22561e0fa0';
const LABEL = 'sellsword';

const registrarAbi = [
  { type: 'function', name: 'isAvailable', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'getRegisterPrice', stateMutability: 'view', inputs: [{ name: 'label', type: 'string' }, { name: 'duration', type: 'uint64' }, { name: 'paymentToken', type: 'address' }], outputs: [{ name: 'base', type: 'uint256' }, { name: 'premium', type: 'uint256' }] },
  { type: 'function', name: 'MIN_COMMITMENT_AGE', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'MAX_COMMITMENT_AGE', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'MIN_REGISTER_DURATION', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
];
const erc20Abi = [
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
];

async function withClient(fn) {
  let lastErr;
  for (const rpc of RPCS) {
    try {
      const client = createPublicClient({ chain: sepolia, transport: http(rpc, { timeout: 20000 }) });
      return await fn(client, rpc);
    } catch (e) { lastErr = e; console.error(`RPC ${rpc} failed: ${e.shortMessage || e.message}`); }
  }
  throw lastErr;
}

await withClient(async (client, rpc) => {
  console.log(`RPC: ${rpc}`);
  const block = await client.getBlockNumber();
  console.log(`Block: ${block}`);
  const eth = await client.getBalance({ address: WALLET });
  console.log(`Sepolia ETH ${WALLET}: ${formatUnits(eth, 18)}`);
  const [available, minAge, maxAge, minDur] = await Promise.all([
    client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'isAvailable', args: [LABEL] }),
    client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'MIN_COMMITMENT_AGE' }),
    client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'MAX_COMMITMENT_AGE' }),
    client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'MIN_REGISTER_DURATION' }),
  ]);
  console.log(`${LABEL}.eth isAvailable: ${available}`);
  console.log(`MIN_COMMITMENT_AGE=${minAge}s MAX_COMMITMENT_AGE=${maxAge}s MIN_REGISTER_DURATION=${minDur}s`);
  const YEAR = 365n * 24n * 3600n;
  for (const [name, token] of [['MockUSDC', MOCK_USDC], ['MockDAI', MOCK_DAI]]) {
    const [dec, bal, sym, price] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [WALLET] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
      client.readContract({ address: ETH_REGISTRAR, abi: registrarAbi, functionName: 'getRegisterPrice', args: [LABEL, YEAR, token] }),
    ]);
    console.log(`${name} (${sym}, ${dec}dp) balance=${formatUnits(bal, dec)} | 1y price base=${formatUnits(price[0], dec)} premium=${formatUnits(price[1], dec)} total=${formatUnits(price[0] + price[1], dec)}`);
  }
});
console.log('PROBE DONE (reads only, nothing signed)');
