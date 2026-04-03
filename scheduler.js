// scheduler.js — Automated price checks every 2 hours
import cron from 'node-cron';
import pLimit from 'p-limit';
import {
  getActiveAlerts, savePrices, getPriceHistory,
  updateChecked, recentlyNotified, saveAnalysis,
} from './database.js';
import { fetchAllFlights, demoFlights } from './fetcher.js';
import { analyzePrices, buildMessages } from './ai.js';
import { sendAlert } from './notifier.js';

const limit = pLimit(3);
let running = false;

export async function runCheck() {
  if (running) { console.log('[Scheduler] Already running — skip'); return; }
  running = true;

  const alerts = getActiveAlerts();
  if (!alerts.length) { console.log('[Scheduler] No active alerts'); running = false; return; }

  console.log(`[Scheduler] ⏰ Checking ${alerts.length} alert(s)…`);
  await Promise.allSettled(alerts.map(a => limit(() => checkAlert(a))));
  running = false;
  console.log('[Scheduler] ✓ Done');
}

async function checkAlert(alert) {
  try {
    const flights = await fetchAllFlights(
      alert.from_iata, alert.to_iata, alert.travel_date,
      alert.passengers || 1, alert.cabin || 'ECONOMY'
    );
    if (!flights.length) { console.log(`[Scheduler] No flights for ${alert.id}`); return; }

    savePrices(alert.id, flights);
    const best = flights[0];
    updateChecked(alert.id, best.priceInr);

    const history  = getPriceHistory(alert.id, 60);
    const route    = `${alert.from_city} (${alert.from_iata}) to ${alert.to_city} (${alert.to_iata})`;
    const analysis = await analyzePrices(history, best.priceInr, alert.target_price, route);
    saveAnalysis(alert.id, best.priceInr, analysis);

    console.log(`[Scheduler] ${alert.from_iata}→${alert.to_iata} | ₹${best.priceInr} | target ₹${alert.target_price} | shouldAlert=${analysis.shouldAlert}`);

    if (analysis.shouldAlert) {
      const cooldown = parseInt(process.env.ALERT_COOLDOWN_HOURS || 6);
      if (!recentlyNotified(alert.id, cooldown)) {
        console.log(`[Scheduler] 🔔 Sending notification for ${alert.id}`);
        const msgs = await buildMessages(alert, best, analysis);
        const r    = await sendAlert(alert, best, msgs);
        console.log(`[Scheduler] email:${r.email?.ok} telegram:${r.telegram?.ok}`);
      } else {
        console.log(`[Scheduler] Cooldown active — skip ${alert.id}`);
      }
    }
  } catch (e) {
    console.error(`[Scheduler] Error ${alert.id}:`, e.message);
  }
}

// Test notification — bypasses cooldown, uses real prices
export async function testNotifyAlert(alertId) {
  const { getAlert } = await import('./database.js');
  const alert = getAlert(alertId);
  if (!alert) return { ok: false, error: 'Alert not found' };

  const flights = await fetchAllFlights(alert.from_iata, alert.to_iata, alert.travel_date, 1, 'ECONOMY');
  const best    = flights[0] || demoFlights(alert.from_iata, alert.to_iata, alert.travel_date)[0];

  const fakeAnalysis = {
    shouldAlert: true, confidence: 0.95, trend: 'falling', trendDir: '↓',
    recommendation: '✅ Test notification — your SkyWatch AI alerts are working!',
    bestTime: 'Tuesday or Wednesday', insight: 'Test sent from SkyWatch AI',
    aiPowered: false,
  };

  const msgs = await buildMessages(alert, best, fakeAnalysis);
  return sendAlert(alert, best, msgs);
}

export function startScheduler() {
  const mins = parseInt(process.env.PRICE_CHECK_INTERVAL_MINUTES || 120);
  const expr = mins >= 60
    ? `0 */${Math.max(1, Math.round(mins / 60))} * * *`
    : `*/${Math.max(1, mins)} * * * *`;

  console.log(`[Scheduler] Auto-check every ${mins}min (${expr})`);
  cron.schedule(expr, () => {
    console.log(`\n[Scheduler] ⏰ ${new Date().toLocaleString('en-IN')}`);
    runCheck();
  });

  setTimeout(() => { console.log('[Scheduler] Initial check…'); runCheck(); }, 10000);
}
