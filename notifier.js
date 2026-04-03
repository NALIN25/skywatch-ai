// notifier.js — Email (Gmail) + Telegram alerts
import nodemailer from 'nodemailer';
import axios from 'axios';
import { logNotif } from './database.js';

// ── EMAIL ─────────────────────────────────────────────────────────────────────
// Try port 465 first, fallback to 587 if it fails
async function createTransport() {
  const user = (process.env.GMAIL_USER || '').trim();
  const pass = (process.env.GMAIL_APP_PASSWORD || '').trim().replace(/\s/g, '');

  if (!user || !pass || user.startsWith('your')) return null;
  if (pass.length < 16) {
    console.error(`[Email] App password too short (${pass.length} chars, need 16)`);
    return null;
  }

  // Try port 465 (SSL) first — most reliable for App Passwords
  try {
    const t = nodemailer.createTransport({
      host: 'smtp.gmail.com', port: 465, secure: true,
      auth: { user, pass },
      connectionTimeout: 8000,
    });
    await t.verify();
    console.log(`[Email] ✅ Connected via port 465 for ${user}`);
    return t;
  } catch (e465) {
    console.log(`[Email] Port 465 failed (${e465.message}), trying 587...`);
    try {
      const t = nodemailer.createTransport({
        host: 'smtp.gmail.com', port: 587, secure: false,
        auth: { user, pass },
        tls: { rejectUnauthorized: false },
        connectionTimeout: 8000,
      });
      await t.verify();
      console.log(`[Email] ✅ Connected via port 587 for ${user}`);
      return t;
    } catch (e587) {
      console.error(`[Email] ❌ Both ports failed. 465: ${e465.message} | 587: ${e587.message}`);
      console.error('[Email] Check: Is 2FA enabled? Is App Password correct (16 chars, no spaces)?');
      return null;
    }
  }
}

let _transport = null;
let _transportFailed = false; // stop retrying on repeated failures

export async function sendEmail(to, subject, html, alertId, price) {
  if (!_transportFailed && !_transport) {
    _transport = await createTransport();
    if (!_transport) _transportFailed = true;
  }

  if (!_transport) {
    console.log(`[Email] ⚠ Skipping — Gmail not connected`);
    if (alertId) logNotif(alertId, 'email_skipped', price, false);
    return { ok: false, reason: 'Gmail transport not available. Check GMAIL_USER and GMAIL_APP_PASSWORD.' };
  }

  try {
    const info = await _transport.sendMail({
      from: `"SkyWatch AI ✈" <${process.env.GMAIL_USER.trim()}>`,
      to, subject, html,
      text: html.replace(/<[^>]+>/g, ' '), // strip HTML for plain text fallback
    });
    console.log(`[Email] ✅ Sent → ${to} | ${info.messageId}`);
    if (alertId) logNotif(alertId, 'email', price, true);
    return { ok: true, messageId: info.messageId };
  } catch (e) {
    console.error('[Email] ❌ Send error:', e.message);
    if (e.message.match(/535|534|auth|credentials|ECONNREFUSED/i)) {
      _transport = null; // reset so next sendEmail retries
      _transportFailed = false;
    }
    if (alertId) logNotif(alertId, 'email', price, false);
    return { ok: false, error: e.message };
  }
}

// ── TELEGRAM ──────────────────────────────────────────────────────────────────
export async function sendTelegram(chatId, text, alertId, price) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const cid   = String(chatId || process.env.TELEGRAM_CHAT_ID || '').trim();

  if (!token || token.startsWith('your_')) {
    console.log('[Telegram] ⚠ BOT_TOKEN not configured');
    return { ok: false, reason: 'Telegram bot token not set in .env' };
  }
  if (!cid || cid.startsWith('your_') || cid === '') {
    console.log('[Telegram] ⚠ CHAT_ID missing');
    return { ok: false, reason: 'Telegram chat_id not set' };
  }

  try {
    const r = await axios.post(
      `https://api.telegram.org/bot${token}/sendMessage`,
      { chat_id: cid, text, parse_mode: 'HTML', disable_web_page_preview: true },
      { timeout: 12000 }
    );
    if (r.data?.ok) {
      console.log(`[Telegram] ✅ Sent to chat ${cid}`);
      if (alertId) logNotif(alertId, 'telegram', price, true);
      return { ok: true };
    } else {
      throw new Error(r.data?.description || 'Unknown error');
    }
  } catch (e) {
    const msg = e.response?.data?.description || e.message;
    console.error('[Telegram] ❌', msg);
    if (alertId) logNotif(alertId, 'telegram', price, false);
    return { ok: false, error: msg };
  }
}

// ── TELEGRAM MESSAGE ──────────────────────────────────────────────────────────
export function buildTelegramMsg(alert, flight, analysis) {
  const tdt  = new Date(alert.travel_date).toLocaleDateString('en-IN', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  const p    = flight.priceInr.toLocaleString('en-IN');
  const tgt  = (+alert.target_price).toLocaleString('en-IN');
  const sav  = alert.target_price - flight.priceInr;
  const dep  = fmtT(flight.departureTime);
  const arr  = fmtT(flight.arrivalTime);
  const h    = Math.floor((flight.durationMinutes || 0) / 60);
  const m    = (flight.durationMinutes || 0) % 60;
  const stps = flight.stops === 0 ? 'Non-stop ✈️' : `${flight.stops} stop`;
  const icon = analysis.trend === 'falling' ? '📉' : analysis.trend === 'rising' ? '📈' : '➡️';
  const urls = flight.allBookingUrls || {};

  return [
    `✈️ <b>SkyWatch AI — Price Alert!</b>`,
    ``,
    `<b>${alert.from_city} → ${alert.to_city}</b>  (${alert.from_iata} → ${alert.to_iata})`,
    `📅 ${tdt}`,
    ``,
    `💰 <b>₹${p}</b> per person`,
    `🛫 ${flight.airline} ${flight.flightNumber || ''} · ${dep} → ${arr} · ${h}h ${m}m · ${stps}`,
    sav > 0 ? `🎯 <b>₹${sav.toLocaleString('en-IN')} below your target of ₹${tgt}!</b>` : `🎯 At your target of ₹${tgt}`,
    ``,
    `${icon} <i>${analysis.recommendation || 'Price hit your target.'}</i>`,
    ``,
    `<b>Book now:</b>`,
    urls.cleartrip  ? `• <a href="${urls.cleartrip}">Cleartrip</a>` : '',
    urls.ixigo      ? `• <a href="${urls.ixigo}">Ixigo</a>` : '',
    urls.makemytrip ? `• <a href="${urls.makemytrip}">MakeMyTrip</a>` : '',
    urls.google     ? `• <a href="${urls.google}">Google Flights</a>` : '',
  ].filter(l => l !== '').join('\n');
}

// ── EMAIL HTML ─────────────────────────────────────────────────────────────────
export function buildEmailHtml(alert, flight, analysis) {
  const tdt  = new Date(alert.travel_date).toLocaleDateString('en-IN', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  const p    = flight.priceInr.toLocaleString('en-IN');
  const tgt  = (+alert.target_price).toLocaleString('en-IN');
  const sav  = alert.target_price - flight.priceInr;
  const dep  = fmtT(flight.departureTime);
  const arr  = fmtT(flight.arrivalTime);
  const h    = Math.floor((flight.durationMinutes || 0) / 60);
  const m2   = (flight.durationMinutes || 0) % 60;
  const stps = flight.stops === 0 ? 'Non-stop' : `${flight.stops} stop`;
  const tc   = analysis.trend === 'rising' ? '#f87171' : analysis.trend === 'falling' ? '#34d399' : '#fbbf24';
  const urls = flight.allBookingUrls || {};
  const main = flight.bookingUrl || urls.cleartrip || '#';

  const bookBtns = [
    urls.cleartrip  && `<a href="${urls.cleartrip}"  style="display:block;background:#1c1c1f;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px 6px;border-radius:8px;text-decoration:none;font-size:12px;">Cleartrip</a>`,
    urls.ixigo      && `<a href="${urls.ixigo}"      style="display:block;background:#1c1c1f;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px 6px;border-radius:8px;text-decoration:none;font-size:12px;">Ixigo</a>`,
    urls.makemytrip && `<a href="${urls.makemytrip}" style="display:block;background:#1c1c1f;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px 6px;border-radius:8px;text-decoration:none;font-size:12px;">MakeMyTrip</a>`,
    urls.easemytrip && `<a href="${urls.easemytrip}" style="display:block;background:#1c1c1f;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px 6px;border-radius:8px;text-decoration:none;font-size:12px;">EaseMyTrip</a>`,
  ].filter(Boolean).join('');

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#09090b;font-family:'Segoe UI',Arial,sans-serif;">
<div style="max-width:500px;margin:0 auto;padding:20px 16px;">
  <div style="background:linear-gradient(135deg,#1c1c1f,#27272a);border:1px solid rgba(245,158,11,.25);border-radius:18px;padding:28px;text-align:center;margin-bottom:10px;">
    <div style="font-size:44px;margin-bottom:8px;">✈️</div>
    <h1 style="color:#f59e0b;font-size:22px;margin:0 0 6px;font-weight:800;">Price Alert!</h1>
    <p style="color:#a1a1aa;margin:0;font-size:14px;">${alert.from_city} → ${alert.to_city}</p>
    <p style="color:#71717a;font-size:12px;margin:3px 0 0;">${tdt}</p>
  </div>
  <div style="background:#1c1c1f;border:1px solid rgba(245,158,11,.15);border-radius:14px;padding:22px;text-align:center;margin-bottom:10px;">
    <p style="color:#71717a;font-size:10px;text-transform:uppercase;letter-spacing:2px;margin:0 0 6px;">Best price found</p>
    <div style="font-size:46px;font-weight:800;color:#f59e0b;letter-spacing:-2px;">₹${p}</div>
    <div style="display:inline-block;margin-top:7px;padding:5px 14px;border-radius:99px;font-size:12px;${sav > 0 ? 'background:#052e16;color:#34d399' : 'background:#27272a;color:#a1a1aa;'}">
      ${sav > 0 ? `🎯 ₹${sav.toLocaleString('en-IN')} below target ₹${tgt}` : `Target: ₹${tgt}`}
    </div>
  </div>
  <div style="background:#1c1c1f;border:1px solid rgba(255,255,255,.06);border-radius:14px;padding:16px 18px;margin-bottom:10px;">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <div style="text-align:center;"><div style="font-size:24px;font-weight:700;color:#fafafa;">${dep}</div><div style="color:#a1a1aa;font-size:11px;">${alert.from_iata}</div></div>
      <div style="flex:1;text-align:center;padding:0 8px;"><div style="color:#71717a;font-size:10px;">${h}h ${m2}m · ${stps}</div><div style="border-top:1px dashed #3f3f46;margin:5px 8px;"></div></div>
      <div style="text-align:center;"><div style="font-size:24px;font-weight:700;color:#fafafa;">${arr}</div><div style="color:#a1a1aa;font-size:11px;">${alert.to_iata}</div></div>
    </div>
    <div style="text-align:center;color:#52525b;font-size:11px;margin-top:8px;">${flight.airline}${flight.flightNumber ? ' · ' + flight.flightNumber : ''}</div>
  </div>
  <div style="background:#1c1c1f;border-left:3px solid ${tc};padding:14px 16px;margin-bottom:12px;border-radius:0 10px 10px 0;">
    <div style="color:${tc};font-size:10px;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:4px;">${analysis.aiPowered ? 'AI Analysis' : 'Price Analysis'} · ${analysis.trend || 'stable'} ${analysis.trendDir || ''}</div>
    <div style="color:#d4d4d8;font-size:13px;line-height:1.6;">${analysis.recommendation || 'Price hit your target!'}</div>
  </div>
  <a href="${main}" style="display:block;background:linear-gradient(135deg,#b45309,#f59e0b);color:#fff;text-align:center;padding:15px;border-radius:11px;text-decoration:none;font-weight:800;font-size:15px;margin-bottom:10px;">✈️ Book Now — ₹${p}</a>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:14px;">${bookBtns}</div>
  <p style="color:#3f3f46;font-size:10px;text-align:center;margin:0;">SkyWatch AI · Alert for ${alert.from_iata}→${alert.to_iata} · ${alert.travel_date}</p>
</div></body></html>`;
}

// ── COMBINED SEND ──────────────────────────────────────────────────────────────
export async function sendAlert(alert, flight, messages) {
  const tgChatId = alert.tg_chat_id || process.env.TELEGRAM_CHAT_ID;
  const tgText   = buildTelegramMsg(alert, flight, messages.analysis || {});

  const [emailR, tgR] = await Promise.all([
    sendEmail(alert.user_email, messages.subject, messages.emailHtml, alert.id, flight.priceInr),
    sendTelegram(tgChatId, tgText, alert.id, flight.priceInr),
  ]);
  return { email: emailR, telegram: tgR };
}

function fmtT(iso) {
  try { return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }); }
  catch { return (iso || '').slice(11, 16) || '--:--'; }
}
