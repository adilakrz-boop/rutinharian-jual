// API Rutin Harian (versi jual): kod akses, jadual notifikasi setiap peranti, waktu solat, admin.
// Diari, gambar dan data lain pembeli TIDAK dihantar ke sini — semuanya kekal dalam telefon mereka.
import { store, json, adminKey, vapid, solatMonth, sendTo } from "../lib/common.mjs";

const MAX_DEV = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanCode = (c) => String(c || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
const cleanDev = (d) => String(d || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40);
const ALPH = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const rnd = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALPH[b % ALPH.length]).join("");
const getCodes = async (st) => (await st.get("codes", { type: "json" })) || {};

async function licensed(st, code, dev) {
  const c = (await getCodes(st))[code];
  return !!(c && !c.revoked && (c.devices || []).some((d) => d.id === dev));
}

export default async (req) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/");
  const route = parts[0];
  const st = store();
  try {
    if (route === "solat") {
      const times = await solatMonth(st, url.searchParams.get("zone"), url.searchParams.get("ym") || "");
      return times ? json({ ok: true, times }) : json({ ok: false, msg: "Waktu solat tidak dapat dimuat dari JAKIM." }, 502);
    }
    if (route === "vapid") return json({ ok: true, key: (await vapid(st)).publicKey });
    if (route === "admin") return admin(req, st, parts[1], url);
    if (req.method !== "POST") return json({ ok: false }, 405);
    const body = await req.json().catch(() => ({}));
    const code = cleanCode(body.code), dev = cleanDev(body.device);

    if (route === "activate") {
      if (!code || dev.length < 8) return json({ ok: false, msg: "Kod tidak sah." }, 400);
      const codes = await getCodes(st), c = codes[code];
      if (!c || c.revoked) { await sleep(700); return json({ ok: false, msg: "Kod tidak sah atau telah dibatalkan." }, 403); }
      c.devices = c.devices || [];
      if (!c.devices.some((d) => d.id === dev)) {
        if (c.devices.length >= MAX_DEV) return json({ ok: false, msg: `Kod ini sudah digunakan di ${MAX_DEV} peranti.` }, 403);
        c.devices.push({ id: dev, at: Date.now(), name: String(body.name || "").slice(0, 40) });
        await st.setJSON("codes", codes);
      }
      return json({ ok: true, used: c.devices.length, max: MAX_DEV });
    }
    if (route === "check") {
      const c = (await getCodes(st))[code];
      const ok = !!(c && !c.revoked && (c.devices || []).some((d) => d.id === dev));
      return json({ ok, used: c ? (c.devices || []).length : 0, max: MAX_DEV });
    }
    if (route === "deactivate") {
      const codes = await getCodes(st), c = codes[code];
      if (c) { c.devices = (c.devices || []).filter((d) => d.id !== dev); await st.setJSON("codes", codes); }
      await st.delete(`dev/${code}/${dev}`).catch(() => {});
      return json({ ok: true });
    }
    // Semua laluan di bawah perlukan kod yang sah untuk peranti ini
    if (!(await licensed(st, code, dev))) { await sleep(400); return json({ ok: false, locked: true, msg: "Kod akses diperlukan." }, 403); }
    const key = `dev/${code}/${dev}`;
    if (route === "sched") {
      const s = body.sched;
      if (!s || typeof s !== "object" || JSON.stringify(s).length > 60000) return json({ ok: false, msg: "Jadual tidak sah." }, 400);
      const cur = (await st.get(key, { type: "json" })) || {};
      const sub = body.sub && typeof body.sub.endpoint === "string" && /^https:\/\//.test(body.sub.endpoint)
        ? { endpoint: body.sub.endpoint, keys: { p256dh: String(body.sub.keys?.p256dh || ""), auth: String(body.sub.keys?.auth || "") } } : cur.sub;
      await st.setJSON(key, { ...cur, sched: s, sub, updated: Date.now() });
      return json({ ok: true, push: !!sub });
    }
    if (route === "test") {
      const cur = await st.get(key, { type: "json" });
      if (!cur || !cur.sub) return json({ ok: false, msg: "Notifikasi belum dihidupkan di peranti ini." }, 400);
      const en = cur.sched && cur.sched.lang === "en";
      const r = await sendTo(st, cur.sub, { title: "Daily Routine", body: en ? "Notifications are working!" : "Notifikasi berfungsi!", tag: "ujian", url: "/" });
      if (r === "gone") { delete cur.sub; await st.setJSON(key, cur); }
      return json({ ok: r === "ok", msg: r === "ok" ? "" : "Notifikasi gagal dihantar. Hidupkan semula notifikasi." });
    }
    return json({ ok: false, msg: "Laluan tidak dikenali." }, 404);
  } catch (e) {
    return json({ ok: false, msg: "Ralat pelayan: " + (e && e.message ? e.message : "tidak diketahui") }, 500);
  }
};

async function admin(req, st, action, url) {
  const k = adminKey();
  if (!k || k.length < 6) return json({ ok: false, msg: "ADMIN_KEY belum ditetapkan di Netlify (sekurang-kurangnya 6 aksara)." }, 500);
  if (req.headers.get("x-admin-key") !== k) { await sleep(800); return json({ ok: false, msg: "Kata laluan admin salah." }, 401); }
  const codes = await getCodes(st);
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const list = () => json({ ok: true, max: MAX_DEV, codes: Object.entries(codes).map(([code, c]) => ({ code, note: c.note || "", created: c.created, revoked: !!c.revoked, devices: (c.devices || []).length })).sort((a, b) => b.created - a.created) });
  if (action === "codes" && req.method === "GET") return list();
  if (action === "create") {
    const qty = Math.min(50, Math.max(1, parseInt(body.qty) || 1)), made = [];
    for (let i = 0; i < qty; i++) { let c; do { c = `RH27-${rnd(4)}-${rnd(4)}`; } while (codes[c]); codes[c] = { note: String(body.note || "").slice(0, 80), created: Date.now(), devices: [] }; made.push(c); }
    await st.setJSON("codes", codes);
    return json({ ok: true, made });
  }
  const code = cleanCode(body.code);
  if (!codes[code]) return json({ ok: false, msg: "Kod tidak dijumpai." }, 404);
  if (action === "revoke") { codes[code].revoked = !!body.revoked; await st.setJSON("codes", codes); return list(); }
  if (action === "reset") {
    for (const d of codes[code].devices || []) await st.delete(`dev/${code}/${d.id}`).catch(() => {});
    codes[code].devices = []; await st.setJSON("codes", codes); return list();
  }
  if (action === "note") { codes[code].note = String(body.note || "").slice(0, 80); await st.setJSON("codes", codes); return list(); }
  if (action === "delete") {
    for (const d of codes[code].devices || []) await st.delete(`dev/${code}/${d.id}`).catch(() => {});
    delete codes[code]; await st.setJSON("codes", codes); return list();
  }
  return json({ ok: false, msg: "Tindakan tidak dikenali." }, 404);
}

export const config = { path: "/api/*" };
