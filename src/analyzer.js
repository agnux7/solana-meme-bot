const axios = require('axios');
const { Connection, PublicKey } = require('@solana/web3.js');

const HELIUS_RPC = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`;
const DEXSCREENER  = 'https://api.dexscreener.com/latest/dex/tokens';
const PUMPFUN_API  = 'https://frontend-api.pump.fun/coins';

async function getDexData(address) {
  const { data } = await axios.get(`${DEXSCREENER}/${address}`, { timeout: 8000 });
  const pair = data.pairs?.find(p => p.chainId === 'solana') ?? data.pairs?.[0];
  if (!pair) return null;
  return {
    price:       parseFloat(pair.priceUsd ?? 0),
    priceChange: pair.priceChange ?? {},
    volume24h:   pair.volume?.h24 ?? 0,
    volume1h:    pair.volume?.h1 ?? 0,
    volume5m:    pair.volume?.m5 ?? 0,
    liquidity:   pair.liquidity?.usd ?? 0,
    marketCap:   pair.marketCap ?? 0,
    fdv:         pair.fdv ?? 0,
    txns24h:     (pair.txns?.h24?.buys ?? 0) + (pair.txns?.h24?.sells ?? 0),
    buys24h:     pair.txns?.h24?.buys ?? 0,
    sells24h:    pair.txns?.h24?.sells ?? 0,
    pairAddress: pair.pairAddress,
    dexId:       pair.dexId,
    createdAt:   pair.pairCreatedAt,
    name:        pair.baseToken?.name ?? 'Unknown',
    symbol:      pair.baseToken?.symbol ?? '???',
  };
}

async function getPumpFunData(address) {
  try {
    const { data } = await axios.get(`${PUMPFUN_API}/${address}`, { timeout: 6000 });
    return {
      name:           data.name,
      symbol:         data.symbol,
      description:    data.description,
      twitter:        data.twitter,
      telegram:       data.telegram,
      website:        data.website,
      devWallet:      data.creator,
      kingOfTheHill:  data.king_of_the_hill_timestamp != null,
      complete:       data.complete, // bonding curve complete = migrated to raydium
      marketCap:      data.usd_market_cap,
    };
  } catch {
    return null;
  }
}

async function getHolders(address) {
  try {
    const conn = new Connection(HELIUS_RPC, 'confirmed');
    const mint  = new PublicKey(address);
    const { value: largest } = await conn.getTokenLargestAccounts(mint);

    // Total supply via token supply endpoint
    const supplyRes = await conn.getTokenSupply(mint);
    const totalSupply = BigInt(supplyRes.value.amount);

    const holders = largest.slice(0, 10).map(h => ({
      address: h.address.toBase58(),
      amount:  BigInt(h.amount),
      pct:     totalSupply > 0n
        ? Number((BigInt(h.amount) * 10000n) / totalSupply) / 100
        : 0,
    }));

    const top10pct = holders.reduce((s, h) => s + h.pct, 0);
    return { holders, top10pct };
  } catch {
    return { holders: [], top10pct: 0 };
  }
}

function scoreRisk(dex, pump, top10pct) {
  let score = 0;
  const flags = [];

  if (top10pct > 60)        { score += 3; flags.push('🔴 Top 10 wallets hold >' + top10pct.toFixed(0) + '% supply'); }
  else if (top10pct > 40)   { score += 2; flags.push('🟡 Top 10 wallets hold ' + top10pct.toFixed(0) + '% supply'); }

  if (dex) {
    if (dex.liquidity < 5000)   { score += 3; flags.push('🔴 Very low liquidity (<$5k)'); }
    else if (dex.liquidity < 20000) { score += 1; flags.push('🟡 Low liquidity (<$20k)'); }

    const ageMs = dex.createdAt ? Date.now() - dex.createdAt : null;
    if (ageMs && ageMs < 3_600_000)  { score += 1; flags.push('🟡 Token < 1 hour old'); }
    if (ageMs && ageMs < 600_000)    { score += 1; flags.push('🔴 Token < 10 minutes old'); }

    const buyRatio = dex.txns24h > 0 ? dex.buys24h / dex.txns24h : 0;
    if (buyRatio > 0.8)   flags.push('🟢 Strong buy pressure (' + (buyRatio * 100).toFixed(0) + '% buys)');
    if (buyRatio < 0.3)   { score += 2; flags.push('🔴 Sell pressure (' + ((1-buyRatio)*100).toFixed(0) + '% sells)'); }
  }

  if (pump?.complete)    flags.push('🟢 Migrated to Raydium (bonding curve complete)');
  if (pump?.kingOfTheHill) flags.push('🟢 King of the Hill on pump.fun');
  if (!pump?.twitter && !pump?.website) { score += 1; flags.push('🟡 No socials'); }

  let label, emoji;
  if (score <= 2)      { label = 'LOW';    emoji = '🟢'; }
  else if (score <= 5) { label = 'MEDIUM'; emoji = '🟡'; }
  else                 { label = 'HIGH';   emoji = '🔴'; }

  return { score, label, emoji, flags };
}

function suggestEntryExit(dex) {
  if (!dex || !dex.price) return null;
  const p = dex.price;
  const mc = dex.marketCap;

  // Entry: current price (or slight dip if price fell >10% in 5m)
  const pctChange5m = dex.priceChange?.m5 ?? 0;
  const entry = pctChange5m < -10
    ? { price: p, note: 'Dip buy opportunity (−' + Math.abs(pctChange5m).toFixed(1) + '% in 5m)' }
    : { price: p, note: 'Current market price' };

  // Exit targets based on market cap milestones
  const exits = [];
  const targets = [100_000, 500_000, 1_000_000, 5_000_000, 10_000_000];
  for (const t of targets) {
    if (mc && t > mc) {
      const multiplier = t / mc;
      exits.push({ mcTarget: t, price: p * multiplier, multiplier });
      if (exits.length === 3) break;
    }
  }

  return { entry, exits };
}

async function analyzeToken(address) {
  const [dex, pump, { holders, top10pct }] = await Promise.all([
    getDexData(address),
    getPumpFunData(address),
    getHolders(address),
  ]);

  const risk    = scoreRisk(dex, pump, top10pct);
  const signals = suggestEntryExit(dex);

  return { dex, pump, holders, top10pct, risk, signals, address };
}

module.exports = { analyzeToken };
