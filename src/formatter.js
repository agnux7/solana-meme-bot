function fmt(n, decimals = 2) {
  if (!n) return '0';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(decimals) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(decimals) + 'K';
  return n.toFixed(decimals);
}

function fmtPrice(p) {
  if (!p) return '$0';
  if (p < 0.000001) return '$' + p.toExponential(2);
  if (p < 0.01)     return '$' + p.toFixed(8);
  if (p < 1)        return '$' + p.toFixed(4);
  return '$' + p.toFixed(2);
}

function fmtPct(n) {
  if (!n) return '0%';
  const sign = n > 0 ? '+' : '';
  return sign + n.toFixed(1) + '%';
}

function fmtAge(ts) {
  if (!ts) return 'unknown';
  const ms = Date.now() - ts;
  const m  = Math.floor(ms / 60_000);
  const h  = Math.floor(m / 60);
  const d  = Math.floor(h / 24);
  if (d > 0)  return `${d}d ${h % 24}h`;
  if (h > 0)  return `${h}h ${m % 60}m`;
  return `${m}m`;
}

function buildAnalysisMessage(result) {
  const { dex, pump, holders, top10pct, risk, signals, address } = result;

  const name   = dex?.name   ?? pump?.name   ?? 'Unknown';
  const symbol = dex?.symbol ?? pump?.symbol ?? '???';

  let msg = '';

  // Header
  msg += `🔍 *${name} (${symbol})*\n`;
  msg += `\`${address}\`\n\n`;

  // Price & market data
  if (dex) {
    msg += `💰 *Price:* ${fmtPrice(dex.price)}`;
    if (dex.priceChange?.h24) msg += `  ${fmtPct(dex.priceChange.h24)} 24h`;
    msg += '\n';
    msg += `📊 *Market Cap:* $${fmt(dex.marketCap)}\n`;
    msg += `💧 *Liquidity:* $${fmt(dex.liquidity)}\n`;
    msg += `📈 *Volume:* 5m $${fmt(dex.volume5m)} · 1h $${fmt(dex.volume1h)} · 24h $${fmt(dex.volume24h)}\n`;
    msg += `🔄 *Txns 24h:* ${dex.buys24h} buys / ${dex.sells24h} sells\n`;
    if (dex.createdAt) msg += `⏱ *Age:* ${fmtAge(dex.createdAt)}\n`;
    msg += '\n';
  }

  // Pump.fun data
  if (pump) {
    if (pump.description) msg += `📝 ${pump.description.slice(0, 100)}${pump.description.length > 100 ? '…' : ''}\n`;
    const socials = [
      pump.twitter  && `[Twitter](${pump.twitter})`,
      pump.telegram && `[Telegram](${pump.telegram})`,
      pump.website  && `[Website](${pump.website})`,
    ].filter(Boolean).join(' · ');
    if (socials) msg += `🔗 ${socials}\n`;
    msg += '\n';
  }

  // Holders
  msg += `👥 *Top Holders*\n`;
  if (holders.length) {
    holders.slice(0, 5).forEach((h, i) => {
      const label = i === 0 ? '👑' : `${i + 1}.`;
      msg += `${label} \`${h.address.slice(0, 6)}…${h.address.slice(-4)}\` — *${h.pct.toFixed(1)}%*\n`;
    });
    msg += `📦 *Top 10 total:* ${top10pct.toFixed(1)}%\n\n`;
  } else {
    msg += `_Could not fetch holder data_\n\n`;
  }

  // Risk
  msg += `${risk.emoji} *Risk: ${risk.label}* (score ${risk.score}/10)\n`;
  risk.flags.forEach(f => { msg += `  • ${f}\n`; });
  msg += '\n';

  // Entry / Exit
  if (signals) {
    msg += `🎯 *Entry*\n`;
    msg += `  • ${fmtPrice(signals.entry.price)} — ${signals.entry.note}\n\n`;

    if (signals.exits.length) {
      msg += `🚀 *Exit Targets*\n`;
      signals.exits.forEach(e => {
        msg += `  • ${fmtPrice(e.price)}  →  $${fmt(e.mcTarget)} mcap  (${e.multiplier.toFixed(1)}x)\n`;
      });
      msg += '\n';
    }
  }

  // Links
  const dexLink   = dex?.pairAddress
    ? `[DexScreener](https://dexscreener.com/solana/${dex.pairAddress})`
    : `[DexScreener](https://dexscreener.com/solana/${address})`;
  const pumpLink  = `[Pump.fun](https://pump.fun/${address})`;
  const solscan   = `[Solscan](https://solscan.io/token/${address})`;
  msg += `🔗 ${dexLink} · ${pumpLink} · ${solscan}`;

  return msg;
}

function buildSpikeAlert(token, currentVol, prevVol, pct) {
  const symbol = token.symbol ?? '???';
  const name   = token.name   ?? 'Unknown';
  return (
    `🚨 *Volume Spike: ${symbol}*\n` +
    `${name}\n` +
    `\`${token.address}\`\n\n` +
    `📈 Volume jumped *+${pct.toFixed(0)}%* in 5 min\n` +
    `  Before: $${fmt(prevVol)}\n` +
    `  Now:    $${fmt(currentVol)}\n\n` +
    `Use /analyze \`${token.address}\` for full report`
  );
}

function buildNewTokenAlert(token) {
  return (
    `🆕 *New Token on Pump.fun*\n\n` +
    `*${token.name}* (${token.symbol})\n` +
    `\`${token.mint}\`\n\n` +
    `Use /analyze \`${token.mint}\` for full analysis`
  );
}

module.exports = { buildAnalysisMessage, buildSpikeAlert, buildNewTokenAlert, fmt, fmtPrice };
