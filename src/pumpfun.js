const WebSocket = require('ws');
const axios     = require('axios');
const { buildSpikeAlert, buildNewTokenAlert } = require('./formatter');

const WS_URL   = 'wss://pumpportal.fun/api/data';
const DEXSCREENER = 'https://api.dexscreener.com/latest/dex/tokens';

// In-memory store: mint → { vol5m_prev, vol5m_curr, symbol, name }
const tokenVolumes = new Map();

let bot;
let subscribers;
let ws;
let reconnectTimer;

function broadcast(message, opts = {}) {
  for (const chatId of subscribers) {
    bot.telegram.sendMessage(chatId, message, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      ...opts,
    }).catch(() => {});
  }
}

async function checkVolumeSpike(mint, symbol, name) {
  try {
    const { data } = await axios.get(`${DEXSCREENER}/${mint}`, { timeout: 6000 });
    const pair = data.pairs?.find(p => p.chainId === 'solana') ?? data.pairs?.[0];
    if (!pair) return;

    const vol5m = pair.volume?.m5 ?? 0;
    const prev  = tokenVolumes.get(mint);

    if (!prev) {
      tokenVolumes.set(mint, { vol5m, symbol, name, address: mint });
      return;
    }

    const minVol = parseFloat(process.env.MIN_VOLUME_USD ?? 5000);
    const threshold = parseFloat(process.env.VOLUME_SPIKE_THRESHOLD ?? 300);

    if (vol5m >= minVol && prev.vol5m > 0) {
      const pctChange = ((vol5m - prev.vol5m) / prev.vol5m) * 100;
      if (pctChange >= threshold) {
        const msg = buildSpikeAlert({ address: mint, symbol, name }, vol5m, prev.vol5m, pctChange);
        broadcast(msg);
      }
    }

    tokenVolumes.set(mint, { vol5m, symbol, name, address: mint });
  } catch {}
}

function connect() {
  ws = new WebSocket(WS_URL);

  ws.on('open', () => {
    console.log('[pump.fun] WebSocket connected');
    // Subscribe to new token launches
    ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
  });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // New token event — subscribe to trades for spike tracking, no alert
    if (msg.mint && msg.name) {
      ws.send(JSON.stringify({ method: 'subscribeTokenTrade', keys: [msg.mint] }));
      return;
    }

    // Trade event — check volume spike every ~20 trades to avoid spamming RPC
    if (msg.mint && msg.txType) {
      const entry = tokenVolumes.get(msg.mint);
      const tradeCount = (entry?._trades ?? 0) + 1;
      tokenVolumes.set(msg.mint, { ...entry, _trades: tradeCount });

      if (tradeCount % 20 === 0) {
        const symbol = entry?.symbol ?? msg.symbol ?? '???';
        const name   = entry?.name   ?? msg.name   ?? 'Unknown';
        checkVolumeSpike(msg.mint, symbol, name);
      }
    }
  });

  ws.on('close', () => {
    console.log('[pump.fun] WebSocket disconnected — reconnecting in 5s...');
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 5000);
  });

  ws.on('error', (err) => {
    console.error('[pump.fun] WebSocket error:', err.message);
  });
}

function startPumpFunListener(telegramBot, subscriberSet) {
  bot         = telegramBot;
  subscribers = subscriberSet;
  connect();
}

module.exports = { startPumpFunListener };
