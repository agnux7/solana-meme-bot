const axios = require('axios');

const MILESTONES = [10_000, 50_000, 100_000, 500_000, 1_000_000];
const MILESTONE_LABELS = {
  10_000:    { emoji: '🔥', label: '$10K' },
  50_000:    { emoji: '🚀', label: '$50K' },
  100_000:   { emoji: '💎', label: '$100K' },
  500_000:   { emoji: '🌙', label: '$500K' },
  1_000_000: { emoji: '🏆', label: '$1M'  },
};

// mint → Set of milestones already alerted
const alerted = new Map();

let bot;
let subscribers;
let intervalHandle;

function broadcast(message) {
  for (const chatId of subscribers) {
    bot.telegram.sendMessage(chatId, message, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
    }).catch(() => {});
  }
}

function checkMilestones(mint, vol24h) {
  if (!alerted.has(mint)) alerted.set(mint, new Set());
  const done = alerted.get(mint);
  for (const ms of MILESTONES) {
    if (vol24h >= ms && !done.has(ms)) {
      done.add(ms);
      return { hit: true, ...MILESTONE_LABELS[ms] };
    }
  }
  return { hit: false };
}

function quickRisk(pair) {
  const flags  = [];
  let   score  = 0;

  const liq      = pair.liquidity?.usd ?? 0;
  const mcap     = pair.marketCap ?? 0;
  const vol24h   = pair.volume?.h24 ?? 0;
  const buys     = pair.txns?.h24?.buys  ?? 0;
  const sells    = pair.txns?.h24?.sells ?? 0;
  const total    = buys + sells;
  const change5m = pair.priceChange?.m5 ?? 0;
  const change1h = pair.priceChange?.h1 ?? 0;
  const ageMs    = pair.pairCreatedAt ? Date.now() - pair.pairCreatedAt : null;

  // Liquidity check
  if (liq < 5_000)        { score += 3; flags.push('🔴 Very low liquidity (<$5K)'); }
  else if (liq < 20_000)  { score += 1; flags.push('🟡 Low liquidity (<$20K)'); }
  else                    { flags.push(`🟢 Liquidity $${fmtNum(liq)}`); }

  // Liq/MCap ratio — healthy is >5%
  if (mcap > 0) {
    const ratio = (liq / mcap) * 100;
    if (ratio < 2)       { score += 2; flags.push(`🔴 Liq/MCap ratio very low (${ratio.toFixed(1)}%)`); }
    else if (ratio < 5)  { score += 1; flags.push(`🟡 Liq/MCap ratio low (${ratio.toFixed(1)}%)`); }
  }

  // Buy/sell pressure
  if (total > 0) {
    const buyPct = (buys / total) * 100;
    if (buyPct >= 60)    { flags.push(`🟢 Buy pressure ${buyPct.toFixed(0)}% (${buys}B / ${sells}S)`); }
    else if (buyPct < 35){ score += 2; flags.push(`🔴 Sell pressure ${(100-buyPct).toFixed(0)}% (${buys}B / ${sells}S)`); }
    else                 { flags.push(`🟡 Mixed pressure (${buys}B / ${sells}S)`); }
  }

  // Price momentum
  if (change5m < -15)    { score += 1; flags.push(`🔴 Dumping ${change5m.toFixed(1)}% in 5m`); }
  else if (change5m > 20){ flags.push(`🟢 Pumping +${change5m.toFixed(1)}% in 5m`); }
  if (change1h < -30)    { score += 1; flags.push(`🔴 Down ${change1h.toFixed(1)}% in 1h`); }

  // Age
  if (ageMs !== null) {
    const mins = Math.floor(ageMs / 60_000);
    const hrs  = Math.floor(mins / 60);
    const age  = hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`;
    if (ageMs < 600_000)      { score += 1; flags.push(`🟡 Very new token (${age} old)`); }
    else if (ageMs < 3_600_000) { flags.push(`⏱ ${age} old`); }
    else                      { flags.push(`⏱ ${age} old`); }
  }

  // Vol/MCap ratio — healthy momentum
  if (mcap > 0 && vol24h > 0) {
    const vmRatio = vol24h / mcap;
    if (vmRatio > 0.5) flags.push(`🟢 High vol/mcap ratio (${(vmRatio * 100).toFixed(0)}%)`);
  }

  const riskLabel = score <= 2 ? '🟢 LOW' : score <= 4 ? '🟡 MEDIUM' : '🔴 HIGH';
  return { score, riskLabel, flags };
}

function buildVolumeAlert(emoji, label, pair) {
  const mint    = pair.baseToken?.address ?? '';
  const symbol  = pair.baseToken?.symbol ?? '???';
  const name    = pair.baseToken?.name   ?? 'Unknown';
  const price   = parseFloat(pair.priceUsd ?? 0);
  const mcap    = pair.marketCap  ?? 0;
  const vol5m   = pair.volume?.m5 ?? 0;
  const vol1h   = pair.volume?.h1 ?? 0;
  const vol24h  = pair.volume?.h24 ?? 0;
  const { riskLabel, flags } = quickRisk(pair);

  const fmtPrice = price < 0.000001 ? price.toExponential(2)
                 : price < 0.01     ? price.toFixed(8)
                 : price < 1        ? price.toFixed(4)
                 :                    price.toFixed(2);

  let msg = `${emoji} *${label} Volume — ${symbol}*\n`;
  msg += `${name}\n`;
  msg += `\`${mint}\`\n\n`;

  msg += `💰 *Price:* $${fmtPrice}\n`;
  msg += `📊 *MCap:* $${fmtNum(mcap)}\n`;
  msg += `📈 *Volume:* 5m $${fmtNum(vol5m)} · 1h $${fmtNum(vol1h)} · 24h $${fmtNum(vol24h)}\n\n`;

  msg += `⚠️ *Risk: ${riskLabel}*\n`;
  flags.forEach(f => { msg += `  • ${f}\n`; });

  msg += `\n_Paste the address above for full analysis_`;
  return msg;
}

function fmtNum(n) {
  if (!n) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
  return n.toFixed(0);
}

async function fetchPumpTokens() {
  const urls = [
    'https://api.dexscreener.com/latest/dex/search?q=pump%20solana',
    'https://api.dexscreener.com/latest/dex/search?q=sol%20pump',
  ];
  const results = new Map();
  for (const url of urls) {
    try {
      const { data } = await axios.get(url, { timeout: 8000 });
      const pairs = (data.pairs ?? []).filter(p =>
        p.chainId === 'solana' &&
        (p.dexId === 'pump' || p.url?.includes('pump.fun')) &&
        p.volume?.h24 > 0
      );
      for (const p of pairs) {
        if (!results.has(p.baseToken?.address)) results.set(p.baseToken?.address, p);
      }
    } catch {}
  }
  return [...results.values()];
}

async function scan() {
  if (subscribers.size === 0) return;
  let pairs;
  try { pairs = await fetchPumpTokens(); } catch { return; }

  for (const pair of pairs) {
    const mint   = pair.baseToken?.address;
    const vol24h = pair.volume?.h24 ?? 0;
    if (!mint) continue;

    const { hit, emoji, label } = checkMilestones(mint, vol24h);
    if (!hit) continue;

    broadcast(buildVolumeAlert(emoji, label, pair));
  }
}

function startVolumeMonitor(telegramBot, subscriberSet) {
  bot         = telegramBot;
  subscribers = subscriberSet;
  scan();
  intervalHandle = setInterval(scan, 60_000);
  console.log('[volume monitor] started — scanning every 60s');
}

function stopVolumeMonitor() {
  clearInterval(intervalHandle);
}

module.exports = { startVolumeMonitor, stopVolumeMonitor };
