// ai.js — Groq AI price analysis + message builder
import Groq from 'groq-sdk';

let _groq = null;
function groq() {
  const key = (process.env.GROQ_API_KEY||'').trim();
  if (!_groq && key && !key.startsWith('your_'))
    _groq = new Groq({ apiKey: key });
  return _groq;
}

// ── RULE-BASED FALLBACK ───────────────────────────────────────────────────────
function ruleAnalysis(history, currentLowest, targetPrice) {
  const prices = history.map(h => h.price_inr || h.min_price || 0).filter(Boolean);
  if (prices.length < 2) {
    return {
      shouldAlert: currentLowest <= targetPrice,
      confidence: 0.5, trend: 'unknown', trendDir: '→',
      pctFromTarget: pct(currentLowest, targetPrice),
      recommendation: currentLowest <= targetPrice
        ? 'Price has hit your target! Consider booking now.'
        : `Price is ₹${(currentLowest - targetPrice).toLocaleString('en-IN')} above target. Monitoring every 2 hours.`,
      bestTime: 'Tuesday or Wednesday, 6–8 weeks before travel',
      insight: 'Tracking started. History builds with each check.',
      aiPowered: false,
    };
  }

  const recent = avg(prices.slice(-4));
  const older  = avg(prices.slice(-10, -4));
  const change = ((recent - older) / older) * 100;
  const lowest = Math.min(...prices);
  const trend  = change > 4 ? 'rising' : change < -4 ? 'falling' : 'stable';
  const trendDir = trend === 'rising' ? '↑' : trend === 'falling' ? '↓' : '→';

  let recommendation;
  if (trend === 'rising' && currentLowest <= targetPrice)
    recommendation = '⚡ Price hit your target and rising — book NOW before it goes higher!';
  else if (trend === 'falling' && currentLowest > targetPrice)
    recommendation = 'Prices are falling — your target may be within reach soon. Hold on.';
  else if (currentLowest <= targetPrice)
    recommendation = '✅ Price is at your target. Market is stable — safe to book now.';
  else
    recommendation = `₹${(currentLowest - targetPrice).toLocaleString('en-IN')} above target. Checking every 2 hours.`;

  return {
    shouldAlert: currentLowest <= targetPrice,
    confidence: currentLowest <= targetPrice ? 0.85 : 0.6,
    trend, trendDir,
    pctFromTarget: pct(currentLowest, targetPrice),
    priceChange: Math.round(change),
    lowestSeen: lowest,
    recommendation,
    bestTime: 'Tuesday or Wednesday evening, 6–8 weeks before departure',
    insight: `All-time low tracked: ₹${lowest.toLocaleString('en-IN')}`,
    aiPowered: false,
  };
}

// ── GROQ ANALYSIS ─────────────────────────────────────────────────────────────
export async function analyzePrices(history, currentLowest, targetPrice, route) {
  const g = groq();
  if (!g) return ruleAnalysis(history, currentLowest, targetPrice);
  try {
    const pts  = history.slice(-20).map(h => ({ d: (h.fetched_at||'').slice(0,10), p: h.price_inr }));
    const low  = Math.min(...history.map(h => h.price_inr || 99999));
    const high = Math.max(...history.map(h => h.price_inr || 0));
    const resp = await g.chat.completions.create({
      model: 'llama-3.3-70b-versatile', max_tokens: 350, temperature: 0.2,
      messages: [{ role: 'user', content:
        `Indian domestic flight price analyst. Return ONLY valid JSON, no markdown.\nRoute: ${route}\nCurrent: ₹${currentLowest} | Target: ₹${targetPrice} | Low: ₹${low} | High: ₹${high}\nData: ${JSON.stringify(pts)}\nReturn: {"shouldAlert":bool,"confidence":0-1,"trend":"rising"|"falling"|"stable","trendDir":"↑"|"↓"|"→","pctFromTarget":number,"recommendation":"2 sentences max","bestTime":"string","insight":"1 observation","aiPowered":true}`
      }],
    });
    const raw = resp.choices[0]?.message?.content?.trim() || '';
    const m   = raw.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('no JSON');
    return JSON.parse(m[0]);
  } catch (e) {
    console.error('[Groq]', e.message);
    return ruleAnalysis(history, currentLowest, targetPrice);
  }
}

// ── MESSAGE BUILDER ───────────────────────────────────────────────────────────
export async function buildMessages(alert, flight, analysis) {
  const route = `${alert.from_city} → ${alert.to_city}`;
  const price = flight.priceInr.toLocaleString('en-IN');
  const h     = Math.floor((flight.durationMinutes||0)/60);
  const m2    = (flight.durationMinutes||0)%60;
  const dep   = fmtT(flight.departureTime);
  const arr   = fmtT(flight.arrivalTime);
  const stops = flight.stops===0?'Non-stop':flight.stops+' stop';

  let whatsapp = `✈️ *Flight Alert!*\n\n*${route}*\n₹${price} · ${flight.airline}\n${dep}→${arr} · ${h}h${m2}m · ${stops}\n\n${analysis.recommendation}\n\nBook: ${flight.bookingUrl}`;

  const g = groq();
  if (g) {
    try {
      const r = await g.chat.completions.create({
        model:'llama-3.3-70b-versatile', max_tokens:160, temperature:0.7,
        messages:[{role:'user', content:`Short WhatsApp flight alert (max 90 words). Route:${route}. Price:₹${price}. ${stops}. ${dep}–${arr}. Tip:${analysis.recommendation}. Use *bold*, flight emoji. Return only message.`}],
      });
      const msg = r.choices[0]?.message?.content?.trim();
      if (msg) whatsapp = msg + `\n\n🔗 Book: ${flight.bookingUrl}`;
    } catch {}
  }

  return {
    subject:   `✈️ Price Alert: ${route} — ₹${price} found!`,
    emailHtml: buildEmailHtml(alert, flight, analysis),
    whatsapp,
    analysis,  // passed through for Telegram builder in notifier.js
  };
}

// ── EMAIL HTML ────────────────────────────────────────────────────────────────
function buildEmailHtml(alert, flight, analysis) {
  const tDt   = new Date(alert.travel_date).toLocaleDateString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  const price = flight.priceInr.toLocaleString('en-IN');
  const tgt   = (+alert.target_price).toLocaleString('en-IN');
  const sav   = alert.target_price - flight.priceInr;
  const dep   = fmtT(flight.departureTime);
  const arr   = fmtT(flight.arrivalTime);
  const h     = Math.floor((flight.durationMinutes||0)/60);
  const m2    = (flight.durationMinutes||0)%60;
  const stops = flight.stops===0?'Non-stop':'1 stop';
  const tc    = analysis.trend==='rising'?'#f87171':analysis.trend==='falling'?'#34d399':'#fbbf24';
  const urls  = flight.allBookingUrls || {};
  const main  = flight.bookingUrl || urls.cleartrip || '#';

  const bookLinks = [
    urls.cleartrip  ? `<a href="${urls.cleartrip}"  style="display:block;background:#27272a;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px;border-radius:8px;text-decoration:none;font-size:12px;margin-bottom:6px;">Cleartrip</a>` : '',
    urls.ixigo      ? `<a href="${urls.ixigo}"      style="display:block;background:#27272a;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px;border-radius:8px;text-decoration:none;font-size:12px;margin-bottom:6px;">Ixigo</a>` : '',
    urls.makemytrip ? `<a href="${urls.makemytrip}" style="display:block;background:#27272a;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px;border-radius:8px;text-decoration:none;font-size:12px;margin-bottom:6px;">MakeMyTrip</a>` : '',
    urls.easemytrip ? `<a href="${urls.easemytrip}" style="display:block;background:#27272a;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px;border-radius:8px;text-decoration:none;font-size:12px;margin-bottom:6px;">EaseMyTrip</a>` : '',
    urls.google     ? `<a href="${urls.google}"     style="display:block;background:#27272a;border:1px solid #3f3f46;color:#d4d4d8;text-align:center;padding:10px;border-radius:8px;text-decoration:none;font-size:12px;margin-bottom:6px;">Google Flights</a>` : '',
  ].join('');

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#09090b;font-family:'Segoe UI',Arial,sans-serif;">
<div style="max-width:500px;margin:0 auto;padding:20px 16px;">
  <div style="background:linear-gradient(135deg,#1c1c1f,#27272a);border:1px solid rgba(245,158,11,.25);border-radius:18px;padding:28px;text-align:center;margin-bottom:10px;">
    <div style="font-size:44px;margin-bottom:8px;">✈️</div>
    <h1 style="color:#f59e0b;font-size:22px;margin:0 0 6px;font-weight:800;">Price Alert!</h1>
    <p style="color:#a1a1aa;margin:0;font-size:14px;">${alert.from_city} (${alert.from_iata}) → ${alert.to_city} (${alert.to_iata})</p>
    <p style="color:#71717a;font-size:12px;margin:3px 0 0;">${tDt}</p>
  </div>
  <div style="background:#1c1c1f;border:1px solid rgba(245,158,11,.15);border-radius:14px;padding:22px;text-align:center;margin-bottom:10px;">
    <p style="color:#71717a;font-size:10px;text-transform:uppercase;letter-spacing:2px;margin:0 0 6px;">Best price found</p>
    <div style="font-size:46px;font-weight:800;color:#f59e0b;letter-spacing:-2px;">₹${price}</div>
    <div style="display:inline-block;margin-top:7px;padding:5px 14px;border-radius:99px;font-size:12px;${sav>0?'background:#052e16;color:#34d399':'background:#27272a;color:#a1a1aa;'}">
      ${sav>0?`🎯 ₹${sav.toLocaleString('en-IN')} below target ₹${tgt}`:`Target: ₹${tgt}`}
    </div>
  </div>
  <div style="background:#1c1c1f;border:1px solid rgba(255,255,255,.06);border-radius:14px;padding:16px 18px;margin-bottom:10px;">
    <div style="display:flex;justify-content:space-between;align-items:center;">
      <div style="text-align:center;"><div style="font-size:24px;font-weight:700;color:#fafafa;">${dep}</div><div style="color:#a1a1aa;font-size:11px;">${alert.from_iata}</div></div>
      <div style="flex:1;text-align:center;padding:0 8px;"><div style="color:#71717a;font-size:10px;">${h}h ${m2}m · ${stops}</div><div style="border-top:1px dashed #3f3f46;margin:5px 8px;"></div></div>
      <div style="text-align:center;"><div style="font-size:24px;font-weight:700;color:#fafafa;">${arr}</div><div style="color:#a1a1aa;font-size:11px;">${alert.to_iata}</div></div>
    </div>
    <div style="text-align:center;color:#52525b;font-size:11px;margin-top:8px;">${flight.airline}${flight.flightNumber?' · '+flight.flightNumber:''}</div>
  </div>
  <div style="background:#1c1c1f;border-left:3px solid ${tc};border-radius:0 10px 10px 0;padding:14px 16px;margin-bottom:12px;">
    <div style="color:${tc};font-size:10px;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:4px;">${analysis.aiPowered?'AI Analysis':'Pattern Analysis'} · ${analysis.trend||''} ${analysis.trendDir||''}</div>
    <div style="color:#d4d4d8;font-size:13px;line-height:1.6;">${analysis.recommendation}</div>
  </div>
  <a href="${main}" style="display:block;background:linear-gradient(135deg,#b45309,#f59e0b);color:#fff;text-align:center;padding:15px;border-radius:11px;text-decoration:none;font-weight:800;font-size:15px;margin-bottom:10px;">✈️ Book Now — ₹${price}</a>
  <div style="margin-bottom:14px;">${bookLinks}</div>
  <p style="color:#3f3f46;font-size:10px;text-align:center;margin:0;">SkyWatch AI · ${alert.from_iata}→${alert.to_iata} · ${alert.travel_date}</p>
</div></body></html>`;
}

const avg = a => a.reduce((x,y)=>x+y,0)/(a.length||1);
const pct = (v,t) => Math.round(((v-t)/t)*100);
const fmtT = iso => {
  try { return new Date(iso).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',hour12:false}); }
  catch { return (iso||'').slice(11,16)||'--:--'; }
};
