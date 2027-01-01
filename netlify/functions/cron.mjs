// Setiap 2 minit: semak jadual setiap peranti berlesen dan hantar notifikasi yang belum ditanda.
// Server hanya tahu masa & status tanda. Tajuk rutin hanya ada jika pembeli sendiri pilih untuk hantar.
import { store, nowMY, toMin, solatMonth, sendTo } from "../lib/common.mjs";

const PRAYERS = [["fajr", "syuruk"], ["dhuhr", "asr"], ["asr", "maghrib"], ["maghrib", "isha"], ["isha", null]];
const NAMES = { ms: { fajr: "Subuh", dhuhr: "Zohor", asr: "Asar", maghrib: "Maghrib", isha: "Isyak" }, en: { fajr: "Fajr", dhuhr: "Dhuhr", asr: "Asr", maghrib: "Maghrib", isha: "Isha" } };
const TX = {
  ms: { on: (p, t) => [`Masuk waktu ${p}`, `${p} ${t}. Tanda dalam app selepas solat.`], late: (p, n) => [`${p} belum ditanda`, `Dah ${n} minit masuk waktu ${p}. Jom solat dulu.`],
    r: (t, tm) => [t || `Rutin ${tm}`, t ? `Rutin · ${tm}` : "Buka app untuk tanda siap."], rlate: (t, n, tm) => [t ? `Belum siap: ${t}` : `Rutin ${tm} belum ditanda`, `Dah ${n} minit lepas ${tm}.`],
    task: (t, tm) => [t ? `Tugasan: ${t}` : "Tugasan hari ini", t ? `Hari ini · ${tm}` : `Ada tugasan pada ${tm}. Buka app.`], rem: (t) => [t || "Peringatan hari ini", t ? "Peringatan" : "Buka app untuk lihat."],
    key: (t) => [t ? `Esok: ${t}` : "Tarikh penting esok", t ? "Tarikh penting" : "Buka app untuk lihat."] },
  en: { on: (p, t) => [`Time for ${p}`, `${p} ${t}. Mark it in the app after praying.`], late: (p, n) => [`${p} not marked yet`, `It's been ${n} minutes since ${p} started.`],
    r: (t, tm) => [t || `Routine ${tm}`, t ? `Routine · ${tm}` : "Open the app to mark it done."], rlate: (t, n, tm) => [t ? `Not done: ${t}` : `Routine ${tm} not marked`, `${n} minutes past ${tm}.`],
    task: (t, tm) => [t ? `Task: ${t}` : "Today's task", t ? `Today · ${tm}` : `You have a task at ${tm}. Open the app.`], rem: (t) => [t || "Today's reminder", t ? "Reminder" : "Open the app to see it."],
    key: (t) => [t ? `Tomorrow: ${t}` : "Key date tomorrow", t ? "Key date" : "Open the app to see it."] },
};
const WIN = 12;

export function dueMessages(s, times, now, sent) {
  const { day, min, dow } = now;
  const done = (s.done && s.done.day === day && s.done.marks) || {};
  const late = Number(s.lateMin) || 30, L = s.lang === "en" ? "en" : "ms", T = TX[L];
  const out = [], add = (k, [title, body], tag) => { if (!sent[k]) out.push({ k, title, body, tag }); };
  const inWin = (t) => min >= t && min < t + WIN;
  if (times && s.solatNotify !== false) for (const [k, endKey] of PRAYERS) {
    if (!times[k] || done["solat:" + k]) continue;
    const t = toMin(times[k]), end = endKey && times[endKey] ? toMin(times[endKey]) : 1440, nm = NAMES[L][k], id = "solat:" + k;
    if (inWin(t)) add(id + ":on", T.on(nm, times[k]), id);
    if (min >= t + late && min < Math.min(t + late + WIN, end)) add(id + ":late", T.late(nm, late), id);
  }
  for (const r of s.items || []) {
    if (!r.time || r.notify === false || !(r.days || []).includes(dow) || done[r.id]) continue;
    const t = toMin(r.time);
    if (inWin(t)) add("r:" + r.id + ":on", T.r(r.title, r.time), r.id);
    if (min >= t + late && min < t + late + WIN) add("r:" + r.id + ":late", T.rlate(r.title, late, r.time), r.id);
  }
  for (const x of s.tasks || []) if (x.due === day && inWin(toMin(x.time || "09:00"))) add("t:" + x.id, T.task(x.title, x.time || "09:00"), "t:" + x.id);
  for (const x of s.reminders || []) if (x.date === day && inWin(toMin(x.time || "09:00"))) add("m:" + x.id, x.key ? T.key(x.title) : T.rem(x.title), "m:" + x.id);
  return out;
}

export default async () => {
  const st = store(), now = nowMY(), ym = now.day.slice(0, 7);
  const codes = (await st.get("codes", { type: "json" })) || {};
  const solat = {};
  let cursor, total = 0;
  const keys = [];
  do { const r = await st.list({ prefix: "dev/", cursor }); keys.push(...(r.blobs || []).map((b) => b.key)); cursor = r.cursor; } while (cursor);
  for (const key of keys) {
    const [, code, dev] = key.split("/");
    const c = codes[code];
    if (!c || c.revoked || !(c.devices || []).some((d) => d.id === dev)) continue;
    const d = await st.get(key, { type: "json" });
    if (!d || !d.sub || !d.sched) continue;
    const zone = d.sched.zone || "SGR01";
    if (!(zone in solat)) { try { solat[zone] = (await solatMonth(st, zone, ym)) || null; } catch (e) { solat[zone] = null; } }
    const times = solat[zone] ? solat[zone][now.day] : null;
    const sent = d.sent && d.sent.day === now.day ? d.sent.k : {};
    const msgs = dueMessages(d.sched, times, now, sent);
    if (!msgs.length) continue;
    let gone = false;
    for (const m of msgs) { const r = await sendTo(st, d.sub, { title: m.title, body: m.body, tag: m.tag, url: "/" }); sent[m.k] = Date.now(); if (r === "gone") { gone = true; break; } total++; }
    d.sent = { day: now.day, k: sent };
    if (gone) delete d.sub;
    await st.setJSON(key, d);
  }
  return new Response("hantar " + total);
};

export const config = { schedule: "*/2 * * * *" };
