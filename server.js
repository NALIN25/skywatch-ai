// server.js — SkyWatch AI v5
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { v4 as uuid } from 'uuid';

import {
  createAlert, getAlert, getUserAlerts, deactivateAlert,
  savePrices, getPriceHistory, getPriceTrend, getLatestAnalysis,
} from './database.js';
import { fetchAllFlights, getTickerPrices } from './fetcher.js';
import { sendEmail, sendTelegram } from './notifier.js';
import { runCheck, startScheduler, testNotifyAlert } from './scheduler.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// ── AIRPORTS ──────────────────────────────────────────────────────────────────
const AIRPORTS = [
  { iata:'BLR', city:'Bengaluru',         name:'Kempegowda International' },
  { iata:'DEL', city:'Delhi',              name:'Indira Gandhi International' },
  { iata:'BOM', city:'Mumbai',             name:'Chhatrapati Shivaji International' },
  { iata:'MAA', city:'Chennai',            name:'Chennai International' },
  { iata:'CCU', city:'Kolkata',            name:'Netaji Subhas Chandra Bose Intl' },
  { iata:'HYD', city:'Hyderabad',          name:'Rajiv Gandhi International' },
  { iata:'COK', city:'Kochi',              name:'Cochin International' },
  { iata:'JAI', city:'Jaipur',             name:'Jaipur International' },
  { iata:'AMD', city:'Ahmedabad',          name:'Sardar Vallabhbhai Patel Intl' },
  { iata:'PNQ', city:'Pune',               name:'Pune Airport' },
  { iata:'GOI', city:'Goa',                name:'Goa International (Dabolim)' },
  { iata:'IXC', city:'Chandigarh',         name:'Chandigarh Airport' },
  { iata:'LKO', city:'Lucknow',            name:'Chaudhary Charan Singh Intl' },
  { iata:'VNS', city:'Varanasi',           name:'Lal Bahadur Shastri Airport' },
  { iata:'GAU', city:'Guwahati',           name:'Lokpriya Gopinath Bordoloi Intl' },
  { iata:'SXR', city:'Srinagar',           name:'Sheikh ul-Alam Airport' },
  { iata:'UDR', city:'Udaipur',            name:'Maharana Pratap Airport' },
  { iata:'ATQ', city:'Amritsar',           name:'Sri Guru Ram Dass Jee Intl' },
  { iata:'JDH', city:'Jodhpur',            name:'Jodhpur Airport' },
  { iata:'BHO', city:'Bhopal',             name:'Raja Bhoj Airport' },
  { iata:'NAG', city:'Nagpur',             name:'Dr. Babasaheb Ambedkar Intl' },
  { iata:'IXZ', city:'Port Blair',         name:'Veer Savarkar International' },
  { iata:'TRV', city:'Thiruvananthapuram', name:'Trivandrum International' },
  { iata:'PAT', city:'Patna',              name:'Jay Prakash Narayan Airport' },
  { iata:'BBI', city:'Bhubaneswar',        name:'Biju Patnaik International' },
  { iata:'IXB', city:'Bagdogra',           name:'Bagdogra Airport' },
  { iata:'VGA', city:'Vijayawada',         name:'Vijayawada Airport' },
  { iata:'DED', city:'Dehradun',           name:'Jolly Grant Airport' },
  { iata:'RPR', city:'Raipur',             name:'Swami Vivekananda Airport' },
  { iata:'IXR', city:'Ranchi',             name:'Birsa Munda Airport' },
  { iata:'GWL', city:'Gwalior',            name:'Rajmata Vijayaraje Scindia Airport' },
  { iata:'IXL', city:'Leh',                name:'Kushok Bakula Rimpochee Airport' },
];

app.get('/api/airports', (req, res) => {
  const q = (req.query.q || '').toLowerCase().trim();
  if (q.length < 2) return res.json([]);
  res.json(AIRPORTS.filter(a =>
    a.iata.toLowerCase().includes(q) ||
    a.city.toLowerCase().includes(q) ||
    a.name.toLowerCase().includes(q)
  ).slice(0, 8));
});

// ── FLIGHT SEARCH ─────────────────────────────────────────────────────────────
app.get('/api/search', async (req, res) => {
  const { from, to, date, pax = 1, cabin = 'ECONOMY' } = req.query;
  if (!from || !to || !date) return res.status(400).json({ error: 'from, to, date required' });
  try {
    const flights = await fetchAllFlights(from.toUpperCase(), to.toUpperCase(), date, parseInt(pax), cabin);
    res.json({ flights, count: flights.length, at: new Date().toISOString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── LIVE TICKER ───────────────────────────────────────────────────────────────
app.get('/api/ticker', async (req, res) => {
  try { res.json(await getTickerPrices()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ── CREATE ALERT ──────────────────────────────────────────────────────────────
app.post('/api/alerts', async (req, res) => {
  const {
    email, fromIata, toIata, fromCity, toCity,
    travelDate, returnDate, pax = 1, cabin = 'ECONOMY',
    targetPrice, tgChatId,
  } = req.body;

  if (!email || !fromIata || !toIata || !travelDate || !targetPrice)
    return res.status(400).json({ error: 'email, fromIata, toIata, travelDate, targetPrice required' });
  if (new Date(travelDate) < new Date())
    return res.status(400).json({ error: 'Travel date must be in the future' });

  const id = uuid();
  // tgChatId priority: field entered on UI → .env global → null
  const finalTgId = (tgChatId || '').trim() || process.env.TELEGRAM_CHAT_ID || null;

  try {
    createAlert({
      id, user_email: email,
      wa_phone: null, wa_apikey: null,
      tg_chat_id: finalTgId,
      from_iata: fromIata.toUpperCase(), to_iata: toIata.toUpperCase(),
      from_city: fromCity || fromIata, to_city: toCity || toIata,
      travel_date: travelDate, return_date: returnDate || null,
      passengers: parseInt(pax), cabin, target_price: parseInt(targetPrice),
    });

    // Fetch initial prices
    const flights = await fetchAllFlights(fromIata.toUpperCase(), toIata.toUpperCase(), travelDate, parseInt(pax), cabin);
    if (flights.length) savePrices(id, flights);
    const curLowest = flights[0]?.priceInr || null;

    // Send welcome notifications immediately on alert creation
    const welcomeMsg = buildWelcomeMsg(fromCity || fromIata, toCity || toIata, fromIata, toIata, travelDate, targetPrice, curLowest, email);

    // Send email confirmation
    sendEmail(email, `✈️ Alert Set: ${fromCity || fromIata} → ${toCity || toIata}`, welcomeMsg.html, null, 0)
      .then(r => console.log(`[Alert Create] Email: ${r.ok}`));

    // Send Telegram confirmation
    if (finalTgId) {
      sendTelegram(finalTgId, welcomeMsg.telegram, null, 0)
        .then(r => console.log(`[Alert Create] Telegram: ${r.ok}`));
    }

    res.status(201).json({
      ok: true, alertId: id,
      currentLowest: curLowest,
      message: `Alert active! Monitoring ${fromIata}→${toIata}. We'll notify at ₹${parseInt(targetPrice).toLocaleString('en-IN')}.`,
    });
  } catch (e) {
    console.error('[POST /api/alerts]', e.message);
    res.status(500).json({ error: e.message });
  }
});

function buildWelcomeMsg(fromCity, toCity, fromIata, toIata, travelDate, targetPrice, curLowest, email) {
  const dt   = new Date(travelDate).toLocaleDateString('en-IN', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  const tgt  = parseInt(targetPrice).toLocaleString('en-IN');
  const cur  = curLowest ? `₹${curLowest.toLocaleString('en-IN')}` : 'checking…';
  const diff = curLowest ? Math.round(((curLowest - targetPrice) / targetPrice) * 100) : null;

  const telegram = [
    `✅ <b>Price Alert Confirmed!</b>`,
    ``,
    `✈️ <b>${fromCity} → ${toCity}</b> (${fromIata}→${toIata})`,
    `📅 ${dt}`,
    ``,
    `🎯 Your target: <b>₹${tgt}</b>`,
    curLowest ? `📊 Current lowest: <b>₹${curLowest.toLocaleString('en-IN')}</b>${diff > 0 ? ` (₹${Math.abs(curLowest - targetPrice).toLocaleString('en-IN')} above target)` : ' 🎉 Already at target!'}` : '',
    ``,
    `⏰ We'll check every 2 hours and notify you the moment prices drop to your target.`,
    ``,
    `<i>SkyWatch AI — Smart Flight Alerts</i>`,
  ].filter(l => l !== '').join('\n');

  const html = `<!DOCTYPE html><html><body style="background:#09090b;font-family:'Segoe UI',Arial,sans-serif;margin:0;padding:0;">
<div style="max-width:480px;margin:0 auto;padding:20px 16px;">
  <div style="background:linear-gradient(135deg,#1c1c1f,#27272a);border:1px solid rgba(245,158,11,.25);border-radius:18px;padding:28px;text-align:center;margin-bottom:10px;">
    <div style="font-size:44px;margin-bottom:8px;">✅</div>
    <h1 style="color:#f59e0b;font-size:22px;margin:0 0 6px;font-weight:800;">Alert Confirmed!</h1>
    <p style="color:#a1a1aa;margin:0;font-size:14px;">${fromCity} → ${toCity}</p>
    <p style="color:#71717a;font-size:12px;margin:3px 0 0;">${dt}</p>
  </div>
  <div style="background:#1c1c1f;border:1px solid rgba(245,158,11,.12);border-radius:14px;padding:20px;margin-bottom:10px;">
    <div style="display:flex;justify-content:space-between;margin-bottom:12px;">
      <div style="text-align:center;flex:1;"><div style="color:#71717a;font-size:10px;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Your Target</div><div style="font-size:28px;font-weight:700;color:#f59e0b;">₹${tgt}</div></div>
      <div style="text-align:center;flex:1;"><div style="color:#71717a;font-size:10px;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px;">Current Price</div><div style="font-size:28px;font-weight:700;color:#fafafa;">${cur}</div></div>
    </div>
    <div style="background:#27272a;border-radius:9px;padding:12px;text-align:center;">
      <p style="color:#a1a1aa;font-size:13px;margin:0;">⏰ We'll check every 2 hours and send you an instant alert when prices hit ₹${tgt}</p>
    </div>
  </div>
  <p style="color:#3f3f46;font-size:10px;text-align:center;margin:0;">SkyWatch AI · Monitoring ${fromIata}→${toIata} · Alerts sent to ${email}</p>
</div></body></html>`;

  return { telegram, html };
}

// ── GET ALERTS ────────────────────────────────────────────────────────────────
app.get('/api/alerts', (req, res) => {
  const { email } = req.query;
  if (!email) return res.status(400).json({ error: 'email required' });
  res.json(getUserAlerts(email));
});

app.get('/api/alerts/:id', (req, res) => {
  const alert = getAlert(req.params.id);
  if (!alert) return res.status(404).json({ error: 'not found' });
  res.json({ alert, trend: getPriceTrend(req.params.id), analysis: getLatestAnalysis(req.params.id)?.result || null });
});

app.get('/api/alerts/:id/history', (req, res) => {
  res.json(getPriceHistory(req.params.id));
});

app.delete('/api/alerts/:id', (req, res) => {
  deactivateAlert(req.params.id); res.json({ ok: true });
});

// ── TEST ENDPOINTS ────────────────────────────────────────────────────────────
app.post('/api/test/email', async (req, res) => {
  const to = req.body.email || process.env.GMAIL_USER;
  if (!to) return res.status(400).json({ error: 'email required' });
  const r = await sendEmail(to, '✅ SkyWatch AI — Email Test',
    `<div style="font-family:sans-serif;padding:24px;background:#1c1c1f;color:#e2e8f0;border-radius:12px;max-width:400px;margin:20px auto;">
      <h2 style="color:#f59e0b;margin-top:0;">✅ Email Working!</h2>
      <p>SkyWatch AI email notifications are configured correctly.</p>
      <p style="color:#71717a;font-size:12px;">Sent: ${new Date().toLocaleString('en-IN')}</p>
    </div>`, null, 0);
  res.json(r);
});

app.post('/api/test/telegram', async (req, res) => {
  const chatId = req.body.chatId || process.env.TELEGRAM_CHAT_ID;
  const r = await sendTelegram(chatId,
    `✅ <b>SkyWatch AI — Telegram Working!</b>\n\nYour Telegram notifications are configured correctly.\n\n<i>${new Date().toLocaleString('en-IN')}</i>`,
    null, 0);
  res.json(r);
});

app.post('/api/test/notify/:id', async (req, res) => {
  try { res.json(await testNotifyAlert(req.params.id)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/check', (req, res) => {
  res.json({ ok: true, message: 'Check triggered' });
  setImmediate(runCheck);
});

// ── HEALTH ────────────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  const ok = (k) => !!(process.env[k] && !process.env[k].startsWith('your_') && process.env[k].length > 8);
  res.json({
    status: 'ok', version: '5.0',
    mode: ok('SERPAPI_KEY') || process.env.DUFFEL_ACCESS_TOKEN?.startsWith('duffel_') ? 'live' : 'demo',
    apis: {
      serpapi:  ok('SERPAPI_KEY'),
      groq:     ok('GROQ_API_KEY'),
      gmail:    ok('GMAIL_USER'),
      telegram: ok('TELEGRAM_BOT_TOKEN'),
    },
    ts: new Date().toISOString(),
  });
});

app.get('*', (_, res) => res.sendFile(join(__dirname, 'public/index.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
  const ok = (k) => process.env[k] && !process.env[k].startsWith('your_') && process.env[k].length > 8;
  console.log(`
✈️  SkyWatch AI v5
${'─'.repeat(44)}
🌐  http://localhost:${PORT}
${'─'.repeat(44)}
SerpApi  : ${ok('SERPAPI_KEY') ? '✅ live prices' : '⚠  demo mode'}
Groq AI  : ${ok('GROQ_API_KEY') ? '✅ AI analysis' : '⚠  rule-based'}
Gmail    : ${ok('GMAIL_USER') ? `✅ ${process.env.GMAIL_USER}` : '⚠  check config'}
Telegram : ${ok('TELEGRAM_BOT_TOKEN') ? `✅ chat ${process.env.TELEGRAM_CHAT_ID}` : '⚠  not configured'}
${'─'.repeat(44)}
  `);
  startScheduler();
});
