// Fungsi kongsi untuk api.mjs dan cron.mjs
import { getStore } from "@netlify/blobs";
import webpush from "web-push";

export const store = () => getStore({ name: "rutinjual", consistency: "strong" });
export const json = (o, s = 200) => Response.json(o, { status: s });
export const adminKey = () => globalThis.Netlify?.env?.get("ADMIN_KEY") || process.env.ADMIN_KEY || "";

const MY = 8 * 3600e3; // Malaysia UTC+8, tiada DST
export function nowMY(ts = Date.now()) {
  const d = new Date(ts + MY);
  return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
}
export const toMin = (t) => { const [h, m] = String(t || "0:0").split(":").map(Number); return (h || 0) * 60 + (m || 0); };

export async function vapid(st) {
  let v = await st.get("vapid", { type: "json" });
  if (!v) { v = webpush.generateVAPIDKeys(); await st.setJSON("vapid", v); }
  return v;
}

const MON = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
const hm = (s) => String(s || "").slice(0, 5);

// Waktu solat JAKIM untuk satu bulan: { 'YYYY-MM-DD': { fajr, syuruk, dhuhr, asr, maghrib, isha } }
export async function solatMonth(st, zone, ym) {
  zone = String(zone || "SGR01").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  if (!/^\d{4}-\d{2}$/.test(ym)) return null;
  const key = `solat/${zone}/${ym}`;
  const cached = await st.get(key, { type: "json" });
  if (cached && Object.keys(cached).length > 25) return cached;
  const [y, m] = ym.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let rows = [];
  try {
    const r = await fetch(`https://www.e-solat.gov.my/index.php?r=esolatApi/TakwimSolat&period=duration&zone=${zone}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ datestart: `${ym}-01`, dateend: `${ym}-${String(last).padStart(2, "0")}` }),
    });
    const j = await r.json();
    rows = j.prayerTime || [];
  } catch (e) {}
  if (!rows.length && nowMY().day.slice(0, 7) === ym) {
    try {
      const r = await fetch(`https://www.e-solat.gov.my/index.php?r=esolatApi/TakwimSolat&period=month&zone=${zone}`);
      rows = (await r.json()).prayerTime || [];
    } catch (e) {}
  }
  const out = {};
  for (const p of rows) {
    const [dd, mon, yy] = String(p.date || "").split("-");
    if (!MON[mon]) continue;
    out[`${yy}-${MON[mon]}-${dd}`] = { fajr: hm(p.fajr), syuruk: hm(p.syuruk), dhuhr: hm(p.dhuhr), asr: hm(p.asr), maghrib: hm(p.maghrib), isha: hm(p.isha) };
  }
  if (Object.keys(out).length) await st.setJSON(key, out);
  return Object.keys(out).length ? out : null;
}

// Hantar satu notifikasi ke satu peranti. Pulangkan "ok", "gone" (langganan tamat) atau "err".
let vapidSet = false;
export async function sendTo(st, sub, payload) {
  if (!vapidSet) { const v = await vapid(st); webpush.setVapidDetails("mailto:noreply@rutin-harian.app", v.publicKey, v.privateKey); vapidSet = true; }
  try { await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: 1800, urgency: "high" }); return "ok"; }
  catch (e) { return e && (e.statusCode === 404 || e.statusCode === 410) ? "gone" : "err"; }
}
