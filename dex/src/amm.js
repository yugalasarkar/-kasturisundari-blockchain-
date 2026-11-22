import { Interface, ZeroAddress, formatUnits, getAddress, isAddress, keccak256, parseUnits, toQuantity } from 'ethers';

export { formatUnits, getAddress, isAddress };
export const native = { address: 'native', symbol: 'NILA', name: 'Native NILA', decimals: 18 };
export const standardFeeBps = 30;
const erc20 = new Interface([
  'function symbol() view returns (string)', 'function name() view returns (string)', 'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)', 'function totalSupply() view returns (uint256)',
  'function deposit() payable', 'function withdraw(uint256)',
]);
const factoryAbi = new Interface(['function getPair(address,address) view returns (address)', 'function allPairsLength() view returns (uint256)', 'function allPairs(uint256) view returns (address)']);
const pairAbi = new Interface(['function getReserves() view returns (uint112,uint112,uint32)', 'function token0() view returns (address)', 'function token1() view returns (address)']);
const routerAbi = new Interface([
  'function factory() view returns (address)', 'function WETH() view returns (address)',
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
  'function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])',
  'function swapExactTokensForETH(uint256,uint256,address[],address,uint256) returns (uint256[])',
  'function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])',
  'function addLiquidityETH(address,uint256,uint256,uint256,address,uint256) payable returns (uint256,uint256,uint256)',
  'function addLiquidity(address,address,uint256,uint256,uint256,uint256,address,uint256) returns (uint256,uint256,uint256)',
  'function removeLiquidityETH(address,uint256,uint256,uint256,address,uint256) returns (uint256,uint256)',
  'function removeLiquidity(address,address,uint256,uint256,uint256,address,uint256) returns (uint256,uint256)',
]);

export const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
export const less = (value, bps) => value * BigInt(10000 - bps) / 10000n;
export const localDeadline = (minutes) => Math.floor(Date.now() / 1000) + minutes * 60;

export function readAmount(input, token) {
  if (!token || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(input) || input.length > 78) throw Error('Enter a valid amount.');
  try {
    const value = parseUnits(input, token.decimals);
    if (value > 0n && value < 2n ** 256n) return value;
  } catch {}
  throw Error('Enter a positive amount within the token’s precision.');
}

export function displayAmount(amount, token, places = 6) {
  const [whole, fraction] = formatUnits(amount, token.decimals).split('.');
  const short = fraction?.slice(0, places).replace(/0+$/, '');
  if (amount > 0n && whole === '0' && !short && places) return '<0.' + '0'.repeat(places - 1) + '1';
  return short ? whole + '.' + short : whole;
}

let requestId = 0;
export async function rpc(method, params = []) {
  const res = await fetch('/rpc', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method, params }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error('The Kasturi RPC is temporarily unavailable.');
  const message = await res.json();
  if (message.error) throw Error(message.error.message || 'The network rejected the request.');
  return message.result;
}

async function call(address, iface, name, args = [], block = 'latest') {
  const result = await rpc('eth_call', [{ to: address, data: iface.encodeFunctionData(name, args) }, block]);
  return iface.decodeFunctionResult(name, result);
}

export async function assertNetwork(config, request) {
  const [id, genesis] = await Promise.all([request('eth_chainId'), request('eth_getBlockByNumber', ['0x0', false])]);
  if (Number(id) !== config.chainId || !same(genesis?.hash, config.genesisHash)) {
    throw Error('This endpoint uses a different KasturiChain ledger. Select the network from rpc.yugala.org.');
  }
}

export class Amm {
  constructor(config) {
    this.config = config;
    this.router = config.contracts.router.address;
    this.factory = config.contracts.factory.address;
    this.wrapped = { ...native, address: config.contracts.wrapped.address, symbol: 'WNILA', name: 'Wrapped NILA' };
  }

  async verify() {
    await assertNetwork(this.config, rpc);
    await Promise.all(Object.values(this.config.contracts).map(async ({ address, codeHash }) => {
      const code = await rpc('eth_getCode', [address, 'latest']);
      if (code === '0x' || keccak256(code) !== codeHash) throw Error('On-chain contract verification failed.');
    }));
    const [[factory], [wrapped]] = await Promise.all([call(this.router, routerAbi, 'factory'), call(this.router, routerAbi, 'WETH')]);
    if (!same(factory, this.factory) || !same(wrapped, this.wrapped.address)) throw Error('The router configuration is invalid.');
  }

  address(token) {
    return token.address === native.address ? this.wrapped.address : token.address;
  }

  pairCount() {
    return call(this.factory, factoryAbi, 'allPairsLength').then(([count]) => count);
  }

  async recentPools(count) {
    const indexes = Array.from({ length: Number(count < 12n ? count : 12n) }, (_, i) => count - BigInt(i) - 1n);
    const results = await Promise.allSettled(indexes.map(async index => {
      const [address] = await call(this.factory, factoryAbi, 'allPairs', [index]);
      const [[a], [b], [reserveA, reserveB]] = await Promise.all([
        call(address, pairAbi, 'token0'), call(address, pairAbi, 'token1'), call(address, pairAbi, 'getReserves'),
      ]);
      const [first, second] = await Promise.all([this.token(a), this.token(b)]);
      return { address, first, second, reserveA, reserveB };
    }));
    return { pools: results.filter(result => result.status === 'fulfilled').map(result => result.value), unreadable: results.filter(result => result.status === 'rejected').length };
  }

  async token(input) {
    const address = getAddress(input);
    if (same(address, this.wrapped.address)) return this.wrapped;
    if (await rpc('eth_getCode', [address, 'latest']) === '0x') throw Error('This address has no token contract on KasturiChain.');
    const [[symbol], [decimals], nameResult] = await Promise.all([
      call(address, erc20, 'symbol'), call(address, erc20, 'decimals'), call(address, erc20, 'name').catch(() => null),
      call(address, erc20, 'totalSupply'),
    ]);
    if (!symbol.trim() || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(symbol)) throw Error('The token symbol is invalid.');
    const name = nameResult?.[0]?.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 70);
    return { address, symbol: symbol.trim().slice(0, 15), name: name || symbol, decimals: Number(decimals), custom: true };
  }

  async balance(token, account) {
    if (token.address === 'native') return BigInt(await rpc('eth_getBalance', [account, 'latest']));
    return (await call(token.address, erc20, 'balanceOf', [account]))[0];
  }

  async allowance(address, account) {
    return (await call(address, erc20, 'allowance', [account, this.router]))[0];
  }

  async pool(a, b, account, block = 'latest') {
    if (!a || !b || same(this.address(a), this.address(b))) return null;
    const tokenA = this.address(a);
    const [address] = await call(this.factory, factoryAbi, 'getPair', [tokenA, this.address(b)], block);
    if (address === ZeroAddress) return null;
    const [[r0, r1], [t0], [totalSupply], lpBalance] = await Promise.all([
      call(address, pairAbi, 'getReserves', [], block),
      call(address, pairAbi, 'token0', [], block),
      call(address, erc20, 'totalSupply', [], block),
      account ? this.balance({ address }, account) : null,
    ]);
    const [reserveA, reserveB] = same(t0, tokenA) ? [r0, r1] : [r1, r0];
    return { address, reserveA, reserveB, totalSupply, lpBalance };
  }

  async quote(a, b, amount) {
    const from = this.address(a);
    const to = this.address(b);
    if (same(from, to)) return null;
    const block = await rpc('eth_blockNumber');
    const choices = [[a, b]];
    if (![from, to].some(address => same(address, this.wrapped.address))) choices.push([a, this.wrapped, b]);
    const checked = await Promise.all(choices.map(async tokens => {
      const path = tokens.map(token => this.address(token));
      const pools = await Promise.all(tokens.slice(1).map((token, i) => this.pool(tokens[i], token, null, block)));
      if (pools.some(pool => !pool?.reserveA || !pool?.reserveB)) return null;
      const [amounts] = await call(this.router, routerAbi, 'getAmountsOut', [amount, path], block);
      const output = amounts.at(-1);
      if (!output) return null;
      let numerator = amount;
      let denominator = 1n;
      for (const pool of pools) {
        numerator *= pool.reserveB;
        denominator *= pool.reserveA;
      }
      const impactBps = (numerator - output * denominator) * 10000n / numerator;
      return { output, path, tokens, pools, impactBps, block };
    }));
    return checked.filter(Boolean).sort((a, b) => a.output === b.output ? 0 : a.output > b.output ? -1 : 1)[0] ?? null;
  }

  tx(address, iface, method, args, value = 0n) {
    return { to: address, data: iface.encodeFunctionData(method, args), ...(value ? { value: toQuantity(value) } : {}) };
  }

  approve(token, amount) {
    return this.tx(token.address, erc20, 'approve', [this.router, amount]);
  }

  wrap(amount, unwrap) {
    return this.tx(this.wrapped.address, erc20, unwrap ? 'withdraw' : 'deposit', unwrap ? [amount] : [], unwrap ? 0n : amount);
  }

  swap(a, b, amount, minimum, path, account, deadline) {
    if (a.address === 'native') return this.tx(this.router, routerAbi, 'swapExactETHForTokens', [minimum, path, account, deadline], amount);
    const method = b.address === 'native' ? 'swapExactTokensForETH' : 'swapExactTokensForTokens';
    return this.tx(this.router, routerAbi, method, [amount, minimum, path, account, deadline]);
  }

  deposit(a, b, x, y, minX, minY, account, deadline) {
    if (a.address === 'native') return this.tx(this.router, routerAbi, 'addLiquidityETH', [b.address, y, minY, minX, account, deadline], x);
    if (b.address === 'native') return this.tx(this.router, routerAbi, 'addLiquidityETH', [a.address, x, minX, minY, account, deadline], y);
    return this.tx(this.router, routerAbi, 'addLiquidity', [a.address, b.address, x, y, minX, minY, account, deadline]);
  }

  remove(a, b, amount, minX, minY, account, deadline) {
    if (a.address === 'native') return this.tx(this.router, routerAbi, 'removeLiquidityETH', [b.address, amount, minY, minX, account, deadline]);
    if (b.address === 'native') return this.tx(this.router, routerAbi, 'removeLiquidityETH', [a.address, amount, minX, minY, account, deadline]);
    return this.tx(this.router, routerAbi, 'removeLiquidity', [a.address, b.address, amount, minX, minY, account, deadline]);
  }
}

export function depositAmounts(pool, x, y) {
  if (!pool?.reserveA || !pool?.reserveB) return [x, y];
  const optimalY = x * pool.reserveB / pool.reserveA;
  return optimalY <= y ? [x, optimalY] : [y * pool.reserveA / pool.reserveB, y];
}

export async function prepare(account, transaction, config) {
  const isPublisher = Boolean(config.publisher && same(account, config.publisher));
  const [suggested, feeBalance] = await Promise.all([
    isPublisher ? '0x0' : rpc('eth_gasPrice'),
    rpc('eth_getBalance', [account, 'latest']),
  ]);
  const minFee = isPublisher ? 0n : BigInt(config.standardFeeWei);
  const gasPrice = toQuantity(BigInt(suggested) > minFee ? BigInt(suggested) : minFee);
  const tx = { ...transaction, from: account, gasPrice, chainId: toQuantity(config.chainId) };
  let estimated;
  try {
    estimated = BigInt(await rpc('eth_estimateGas', [tx]));
  } catch (error) {
    throw Error('Transaction simulation failed. ' + error.message);
  }
  const gas = estimated * 115n / 100n;
  if (BigInt(feeBalance) < BigInt(transaction.value ?? '0x0') + gas * BigInt(gasPrice)) throw Error('This wallet needs more NILA to cover the amount and network fee.');
  return { transaction: { ...tx, gas: toQuantity(gas) }, fee: estimated * BigInt(gasPrice), maxFee: gas * BigInt(gasPrice) };
}
