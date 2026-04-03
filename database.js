// database.js — SQLite with better-sqlite3
import Database from 'better-sqlite3';
import { mkdirSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH ? resolve(process.env.DB_PATH) : resolve(__dirname, 'data/flights.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

// ── SCHEMA ──────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS alerts (
    id           TEXT PRIMARY KEY,
    user_email   TEXT NOT NULL,
    wa_phone     TEXT,
    wa_apikey    TEXT,
    tg_chat_id   TEXT,
    from_iata    TEXT NOT NULL,
    to_iata      TEXT NOT NULL,
    from_city    TEXT NOT NULL,
    to_city      TEXT NOT NULL,
    travel_date  TEXT NOT NULL,
    return_date  TEXT,
    passengers   INTEGER DEFAULT 1,
    cabin        TEXT DEFAULT 'ECONOMY',
    target_price INTEGER NOT NULL,
    is_active    INTEGER DEFAULT 1,
    lowest_seen  INTEGER,
    created_at   TEXT DEFAULT (datetime('now')),
    last_checked TEXT
  );

  CREATE TABLE IF NOT EXISTS price_history (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id         TEXT NOT NULL,
    airline          TEXT NOT NULL,
    airline_code     TEXT,
    flight_number    TEXT,
    departure_time   TEXT NOT NULL,
    arrival_time     TEXT NOT NULL,
    duration_minutes INTEGER DEFAULT 0,
    stops            INTEGER DEFAULT 0,
    price_inr        INTEGER NOT NULL,
    source           TEXT NOT NULL,
    booking_url      TEXT,
    fetched_at       TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id     TEXT NOT NULL,
    channel      TEXT NOT NULL,
    price        INTEGER,
    success      INTEGER DEFAULT 1,
    sent_at      TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS analyses (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id     TEXT NOT NULL,
    price        INTEGER,
    result_json  TEXT,
    created_at   TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_ph_alert  ON price_history(alert_id, fetched_at);
  CREATE INDEX IF NOT EXISTS idx_al_active ON alerts(is_active, travel_date);
`);

// ── ALERTS ───────────────────────────────────────────────────────────────────
export const createAlert = (d) =>
  db.prepare(`INSERT INTO alerts
    (id,user_email,wa_phone,wa_apikey,tg_chat_id,from_iata,to_iata,from_city,to_city,
     travel_date,return_date,passengers,cabin,target_price)
    VALUES(@id,@user_email,@wa_phone,@wa_apikey,@tg_chat_id,@from_iata,@to_iata,@from_city,@to_city,
           @travel_date,@return_date,@passengers,@cabin,@target_price)`)
  .run(d);

export const getAlert = (id) =>
  db.prepare('SELECT * FROM alerts WHERE id=?').get(id);

export const getActiveAlerts = () =>
  db.prepare(`SELECT * FROM alerts WHERE is_active=1 AND date(travel_date)>=date('now')`).all();

export const getUserAlerts = (email) =>
  db.prepare(`
    SELECT a.*,
      (SELECT MIN(price_inr) FROM price_history WHERE alert_id=a.id) as lowest_price,
      (SELECT COUNT(*)       FROM price_history WHERE alert_id=a.id) as data_points,
      (SELECT MAX(fetched_at)FROM price_history WHERE alert_id=a.id) as last_fetch
    FROM alerts a WHERE a.user_email=? ORDER BY a.created_at DESC`)
  .all(email);

export const deactivateAlert = (id) =>
  db.prepare('UPDATE alerts SET is_active=0 WHERE id=?').run(id);

export const updateChecked = (id, lowest) =>
  db.prepare(`UPDATE alerts SET last_checked=datetime('now'), lowest_seen=? WHERE id=?`).run(lowest, id);

// ── PRICES ───────────────────────────────────────────────────────────────────
export const savePrices = (alertId, prices) => {
  const stmt = db.prepare(`INSERT INTO price_history
    (alert_id,airline,airline_code,flight_number,departure_time,
     arrival_time,duration_minutes,stops,price_inr,source,booking_url)
    VALUES(@alertId,@airline,@airlineCode,@flightNumber,@departureTime,
           @arrivalTime,@durationMinutes,@stops,@priceInr,@source,@bookingUrl)`);
  db.transaction((rows) => rows.forEach(r => stmt.run({ alertId, ...r })))(prices);
};

export const getPriceHistory = (alertId, limit = 300) =>
  db.prepare(`SELECT * FROM price_history WHERE alert_id=? ORDER BY fetched_at ASC LIMIT ?`).all(alertId, limit);

export const getPriceTrend = (alertId) =>
  db.prepare(`
    SELECT date(fetched_at) as date,
           MIN(price_inr) as min_price,
           AVG(price_inr) as avg_price,
           COUNT(*) as n
    FROM price_history WHERE alert_id=?
    GROUP BY date(fetched_at) ORDER BY date ASC`).all(alertId);

export const getRecentPrices = (alertId, hours = 72) =>
  db.prepare(`SELECT * FROM price_history WHERE alert_id=?
    AND fetched_at>=datetime('now','-${hours} hours') ORDER BY fetched_at DESC`).all(alertId);

// ── NOTIFICATIONS ─────────────────────────────────────────────────────────────
export const logNotif = (alertId, channel, price, success) =>
  db.prepare(`INSERT INTO notifications (alert_id,channel,price,success) VALUES(?,?,?,?)`).run(alertId, channel, price, success ? 1 : 0);

export const recentlyNotified = (alertId, hours = 6) =>
  db.prepare(`SELECT COUNT(*) as n FROM notifications WHERE alert_id=?
    AND sent_at>=datetime('now','-${hours} hours') AND success=1`).get(alertId).n > 0;

// ── ANALYSES ──────────────────────────────────────────────────────────────────
export const saveAnalysis = (alertId, price, result) =>
  db.prepare(`INSERT INTO analyses (alert_id,price,result_json) VALUES(?,?,?)`).run(alertId, price, JSON.stringify(result));

export const getLatestAnalysis = (alertId) => {
  const row = db.prepare(`SELECT * FROM analyses WHERE alert_id=? ORDER BY created_at DESC LIMIT 1`).get(alertId);
  return row ? { ...row, result: JSON.parse(row.result_json) } : null;
};

export default db;
