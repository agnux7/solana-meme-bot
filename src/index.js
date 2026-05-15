require('dotenv').config();
const { Telegraf } = require('telegraf');
const { analyzeToken }         = require('./analyzer');
const { buildAnalysisMessage } = require('./formatter');
const { startPumpFunListener } = require('./pumpfun');
const { startVolumeMonitor }   = require('./volume_monitor');

if (!process.env.TELEGRAM_BOT_TOKEN) {
  console.error('Missing TELEGRAM_BOT_TOKEN in .env'); process.exit(1);
}
if (!process.env.HELIUS_API_KEY) {
  console.error('Missing HELIUS_API_KEY in .env'); process.exit(1);
}

const bot         = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);
const subscribers = new Set(); // shared across all modules

// ── /start ───────────────────────────────────────────────────────────────────
bot.command('start', (ctx) => {
  ctx.replyWithMarkdown(
    `👋 *Solana Meme Bot*\n\n` +
    `Paste any contract address to analyze it instantly.\n\n` +
    `*Commands:*\n` +
    `• /alerts — Toggle automatic volume alerts\n` +
    `• /help — Show this message\n\n` +
    `*Alerts notify you when:*\n` +
    `• 🔥 Token hits $10K, $50K, $100K, $500K or $1M volume\n` +
    `• 🆕 New token launches on pump.fun\n` +
    `• 🚨 Volume spikes >300% in 5 minutes`
  );
});

bot.command('help', (ctx) => ctx.replyWithMarkdown(
  `*Solana Meme Bot*\n\n` +
  `Paste any Solana contract address — I'll analyze it instantly.\n\n` +
  `*/alerts* — Subscribe/unsubscribe from live alerts\n\n` +
  `*Alert types:*\n` +
  `• 🔥 Volume milestones: $10K → $50K → $100K → $500K → $1M\n` +
  `• 🆕 New pump.fun token launches\n` +
  `• 🚨 Volume spikes >300% in 5 min`
));

// ── /alerts ──────────────────────────────────────────────────────────────────
function alertsMenu(ctx) {
  const on = subscribers.has(ctx.chat.id);
  return ctx.replyWithMarkdown(
    `🔔 *Alerts*\n\nStatus: ${on ? '✅ ON' : '🔕 OFF'}\n\n` +
    `Notifies you when pump\\.fun tokens hit $10K → $50K → $100K → $500K → $1M volume\\.`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Turn ON',  callback_data: 'alerts_on'  },
          { text: '🔕 Turn OFF', callback_data: 'alerts_off' },
        ]],
      },
    }
  );
}

bot.command('alerts', alertsMenu);
bot.command('stopalerts', (ctx) => {
  subscribers.delete(ctx.chat.id);
  ctx.reply('🔕 Alerts stopped. Send /alerts to re-enable.');
});

bot.action('alerts_on', (ctx) => {
  subscribers.add(ctx.chat.id);
  ctx.answerCbQuery('✅ Alerts ON');
  ctx.editMessageText('🔔 *Alerts ON* — you\'ll be notified on volume milestones.', {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ Turn ON',  callback_data: 'alerts_on'  },
        { text: '🔕 Turn OFF', callback_data: 'alerts_off' },
      ]],
    },
  });
});

bot.action('alerts_off', (ctx) => {
  subscribers.delete(ctx.chat.id);
  ctx.answerCbQuery('🔕 Alerts OFF');
  ctx.editMessageText('🔕 *Alerts OFF* — send /alerts to re-enable.', {
    parse_mode: 'Markdown',
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ Turn ON',  callback_data: 'alerts_on'  },
        { text: '🔕 Turn OFF', callback_data: 'alerts_off' },
      ]],
    },
  });
});

// ── Contract address (auto-analyze) ──────────────────────────────────────────
async function runAnalysis(ctx, address) {
  const loading = await ctx.reply('🔍 Analyzing… this takes a few seconds.');
  try {
    const result  = await analyzeToken(address);
    const message = buildAnalysisMessage(result);
    await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id).catch(() => {});
    await ctx.replyWithMarkdown(message, { disable_web_page_preview: true });
  } catch (err) {
    await ctx.telegram.deleteMessage(ctx.chat.id, loading.message_id).catch(() => {});
    await ctx.reply(`❌ Analysis failed: ${err.message}`);
  }
}

bot.on('text', async (ctx) => {
  const text = ctx.message.text.trim();
  // Ignore commands
  if (text.startsWith('/')) return;
  // Detect Solana address
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text)) {
    return runAnalysis(ctx, text);
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────
bot.launch().then(() => console.log('✅ Telegram bot running'));

startPumpFunListener(bot, subscribers);
startVolumeMonitor(bot, subscribers);

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
