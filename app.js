import { openStore, isConfigured, sha256hex, ownersOf } from "./store.js?v=13";
import { KEY_SALT, KEY_ITERATIONS, MIN_PASS_LENGTH, LEGACY_GROUP_CODE } from "./groupe.js?v=13";

const $ = (id) => document.getElementById(id);
const DAYS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Durée de vie d'une annonce : 2 heures. */
const POST_TTL = 2 * 3600e3;
const pad = (n) => String(n).padStart(2, "0");

// ---------- Dates ----------
export const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayIso = () => iso(new Date());
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); return addDays(x, -((x.getDay() + 6) % 7)); };
const fmtLong = (d) => d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

/** Premier jour encore modifiable : aujourd'hui tant que le retour n'est pas passé depuis 30 min, sinon demain. */
export function firstOpenDay(now, retour) {
  const [h, m] = (retour || "18:00").split(":").map(Number);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return now.getHours() * 60 + now.getMinutes() > h * 60 + m + 30 ? addDays(d, 1) : d;
}

/** Prochain trajet : le premier jour ouvré à venir, ou un samedi/dimanche si quelqu'un y est inscrit. */
export function nextRideDay(now, retour, hasRiders = () => false) {
  let d = firstOpenDay(now, retour);
  while ((d.getDay() === 0 || d.getDay() === 6) && !hasRiders(iso(d))) d = addDays(d, 1);
  return d;
}
const someoneRides = (date) => Object.keys(riders).some((u) => { const x = dayOf(u, date); return x && (x.aller || x.retour); });

/** Code administrateur : 20 caractères faciles à recopier (≈ 100 bits), affiché par groupes de 4. */
const ACODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newAdminCode() {
  const bytes = new Uint8Array(20); crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ACODE_ALPHABET[b % 32]).join("").replace(/(.{4})(?!$)/g, "$1-");
}
const normAdminCode = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
let freshAdminCode = null; // affiché une seule fois, juste après sa création

function randomId(n) {
  const bytes = new Uint8Array(n); crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** Message d'erreur compréhensible pour les erreurs Firebase les plus courantes. */
function explain(err) {
  const c = String(err?.code || "");
  if (c === "auth/operation-not-allowed" || c === "auth/admin-restricted-operation" || c === "auth/configuration-not-found")
    return "la connexion anonyme n'est pas activée dans Firebase (Authentication → Méthode de connexion → Anonyme).";
  if (c === "permission-denied" || c.endsWith("/permission-denied"))
    return "Firebase a refusé l'opération. Vérifiez que les règles de firestore.rules sont publiées et que la connexion anonyme est activée.";
  if (c === "unavailable" || c === "auth/network-request-failed") return "pas de connexion réseau. Réessayez dans un instant.";
  return err?.message || String(err);
}

/** Prénom comparable : sans majuscules, accents ni espaces superflus (« Léo » = « leo »). */
const sameName = (a) => String(a || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLowerCase();

// ---------- Stockage local (préférences de cet appareil) ----------
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// ---------- Avatars (initiales sur une couleur dérivée du nom) ----------
function avatar(name) {
  const el = document.createElement("span"); el.className = "av"; el.setAttribute("aria-hidden", "true");
  const n = (name || "?").trim();
  let h = 0; for (const c of n) h = (h * 31 + c.codePointAt(0)) >>> 0;
  el.style.background = `hsl(${h % 360} 45% 40%)`;
  el.textContent = n.split(/\s+/).map((p) => p[0] || "").join("").slice(0, 2).toUpperCase();
  return el;
}

// ---------- État ----------
let store = null, code = null, secret = null, meId = null;
let cfg = {}, riders = {}, weekOffset = 0, rideDay = new Date();
let pickedDay = null; // jour futur choisi par l'utilisateur (AAAA-MM-JJ), sinon le prochain trajet
const fromIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
let groupLoaded = false, ridersLoaded = false;

function show(view) {
  for (const v of ["view-lock", "view-home", "view-who", "view-main"]) $(v).hidden = v !== view;
  if (view !== "view-main" && location.hash) history.replaceState(null, "", location.pathname);
  $("facts").hidden = view === "view-home" || view === "view-lock";
  $("btn-logout").hidden = view === "view-home" || view === "view-lock";
  $("btn-config").hidden = view !== "view-main" || !isAdmin();
}

function banner(msg, err) {
  const b = $("banner");
  if (!msg) { b.hidden = true; return; }
  b.hidden = false; b.className = "banner" + (err ? " err" : "");
  b.replaceChildren();
  if (typeof msg === "string") b.textContent = msg; else b.append(msg);
}

function demoBanner() {
  if (isConfigured) return;
  const s = document.createElement("span");
  const st = document.createElement("strong"); st.textContent = "Mode démo : ";
  s.append(st, "les données restent dans ce navigateur. Pour partager le planning avec le groupe, renseignez firebase-config.js (voir le README).");
  banner(s);
}

// ---------- Rendu ----------
function renderConfig() {
  $("g-name").textContent = cfg.name || "Vélotaf";
  document.title = cfg.name ? (cfg.name === "Vélotaf" ? "Vélotaf" : `${cfg.name} · Vélotaf`) : "Vélotaf";
  $("g-meet").textContent = cfg.meet || "À définir";
  $("g-aller").textContent = cfg.aller || "--:--";
  $("g-retour").textContent = cfg.retour || "--:--";
  $("g-dest").textContent = cfg.dest || "À définir";
  $("g-km").textContent = cfg.km ? `${String(cfg.km).replace(".", ",")} km` : "— km";
  $("t-aller-time").textContent = cfg.aller || "--:--";
  $("t-retour-time").textContent = cfg.retour || "--:--";
  $("route-panel").hidden = !cfg.route;
  $("route-text").textContent = cfg.route || "";
}

const nameOf = (id) => (id === meId ? "Moi" : (riders[id] && riders[id].name) || "Cycliste");
const dayOf = (id, date) => (riders[id] && riders[id].days && riders[id].days[date]) || null;

function chip(id) {
  const el = document.createElement("span"); el.className = "chip";
  const s = document.createElement("span"); s.textContent = nameOf(id);
  el.append(avatar(riders[id] && riders[id].name), s);
  return el;
}

/** Heure de départ d'un cycliste pour un trajet ("aller" ou "retour"), ou null s'il ne le fait pas. */
const timeOf = (x, leg) => (x && x[leg] ? x[`${leg}At`] || cfg[leg] || "--:--" : null);
/** Point de départ du matin d'un cycliste : le sien s'il l'a changé, sinon le rendez-vous du groupe. */
const placeOf = (x) => (x && x.aller ? x.allerFrom || cfg.meet || "" : null);

/** Heure de retour la plus tardive du jour (habituelle ou choisie par un cycliste). */
function latestRetour(date) {
  let latest = cfg.retour || "18:00";
  for (const id of Object.keys(riders)) { const t = timeOf(dayOf(id, date), "retour"); if (t && t !== "--:--" && t > latest) latest = t; }
  return latest;
}

function render() {
  const first = iso(firstOpenDay(new Date(), latestRetour(todayIso())));
  const next = nextRideDay(new Date(), latestRetour(todayIso()), someoneRides);
  if (pickedDay && (pickedDay < first || pickedDay === iso(next))) pickedDay = null;
  rideDay = pickedDay ? fromIso(pickedDay) : next;
  const rd = iso(rideDay);
  $("today-h").textContent = pickedDay ? "Trajet prévu" : "Le prochain trajet";
  $("day-prev").disabled = rd <= first;
  $("day-reset").hidden = !pickedDay;
  const ids = Object.keys(riders);

  $("today-date").textContent = (rd === todayIso() ? "Aujourd'hui, " : "") + fmtLong(rideDay);
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), "fr");
  const mine = dayOf(meId, rd) || {};

  for (const leg of ["aller", "retour"]) {
    // Cyclistes regroupés par heure (et, le matin, par point de départ)
    const box = $(`t-${leg}`); box.replaceChildren();
    const slots = new Map(), groups = new Map();
    ids.forEach((u) => {
      const x = dayOf(u, rd), t = timeOf(x, leg); if (!t) return;
      if (!slots.has(t)) slots.set(t, []); slots.get(t).push(u);
      const place = leg === "aller" ? placeOf(x) : "";
      const key = `${t}|${place}`;
      if (!groups.has(key)) groups.set(key, { t, place, ids: [] }); groups.get(key).ids.push(u);
    });
    const times = [...slots.keys()].sort();
    const multiPlaces = new Set([...groups.values()].map((g) => g.place)).size > 1;
    [...groups.values()].sort((a, b) => a.t.localeCompare(b.t) || a.place.localeCompare(b.place, "fr")).forEach((g) => {
      const row = document.createElement("div"); row.className = "slot";
      const tm = document.createElement("span"); tm.className = "slot-time mono"; tm.textContent = g.t;
      const ppl = document.createElement("div"); ppl.className = "people";
      if (g.place && (g.place !== cfg.meet || multiPlaces)) { const pl = document.createElement("span"); pl.className = "slot-place"; pl.textContent = `depuis ${g.place}`; ppl.append(pl); }
      g.ids.sort(byName).forEach((u) => ppl.append(chip(u)));
      row.append(tm, ppl); box.append(row);
    });
    if (!times.length) { const e = document.createElement("span"); e.className = "empty"; e.textContent = "Personne d'inscrit pour l'instant."; box.append(e); }
    $(`t-${leg}-n`).textContent = [...slots.values()].reduce((n, l) => n + l.length, 0);
    $(`t-${leg}-time`).textContent = times.length > 1 ? `${times[0]} → ${times[times.length - 1]}` : (times[0] || cfg[leg] || "--:--");

    // Mon bouton, mon heure, et raccourcis vers les heures déjà choisies par d'autres
    $(`me-${leg}`).setAttribute("aria-pressed", mine[leg] ? "true" : "false");
    $(`me-${leg}-wrap`).hidden = !mine[leg];
    if (mine[leg]) {
      const myT = timeOf(mine, leg), input = $(`me-${leg}-at`);
      if (document.activeElement !== input) input.value = myT === "--:--" ? "" : myT;
      const sl = $(`${leg}-slots`); sl.replaceChildren();
      const others = new Set([cfg[leg], ...times].filter((t) => t && t !== "--:--" && t !== myT));
      [...others].sort().forEach((t) => {
        const b = document.createElement("button"); b.type = "button"; b.className = "slot-btn mono"; b.dataset.time = t;
        const n = (slots.get(t) || []).length;
        b.textContent = n ? `${t} · ${n}` : t;
        b.title = n ? `Partir à ${t} avec ${n} cycliste${n > 1 ? "s" : ""}` : `Partir à ${t} (heure habituelle)`;
        sl.append(b);
      });
    }
  }

  // Mon point de départ du matin + raccourcis vers les points déjà choisis par d'autres
  if (mine.aller) {
    const myP = placeOf(mine), input = $("me-aller-from");
    if (document.activeElement !== input) input.value = myP;
    input.placeholder = cfg.meet || "Point de rendez-vous";
    const counts = new Map();
    ids.forEach((u) => { const p = placeOf(dayOf(u, rd)); if (p) counts.set(p, (counts.get(p) || 0) + 1); });
    const pl = $("aller-places"); pl.replaceChildren();
    [...new Set([cfg.meet, ...counts.keys()])].filter((p) => p && p !== myP).sort((a, b) => a.localeCompare(b, "fr")).forEach((p) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "slot-btn"; b.dataset.place = p;
      const n = counts.get(p) || 0;
      b.textContent = n ? `${p} · ${n}` : p;
      b.title = p === cfg.meet ? "Point de rendez-vous habituel du groupe" : `Partir de ${p}`;
      pl.append(b);
    });
  }

  renderWeek(ids);
  renderEditor();
  renderFeed(ids);
  renderStats(ids);
}

function renderWeek(ids) {
  const start = addDays(monday(new Date()), weekOffset * 7);
  const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(start, i));
  const short = (d) => d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  $("wk-label").textContent = `${short(dates[0])} – ${short(dates[6])}`;
  const t = $("week"); t.replaceChildren();
  const tIso = todayIso();

  const hr = t.createTHead().insertRow();
  hr.append(document.createElement("th"));
  dates.forEach((d, i) => {
    const di = iso(d), th = document.createElement("th");
    th.className = [di === tIso && "today", di === iso(rideDay) && "sel", i >= 5 && "we"].filter(Boolean).join(" ");
    const s = document.createElement("span"); s.className = "d"; s.textContent = d.getDate();
    if (di >= iso(firstOpenDay(new Date(), latestRetour(tIso)))) {
      // Jour à venir : un clic l'ouvre dans la carte du haut pour régler ses horaires
      const b = document.createElement("button"); b.type = "button"; b.className = "daybtn"; b.dataset.day = di;
      b.setAttribute("aria-label", `Régler mes horaires du ${fmtLong(d)}`);
      b.append(DAYS[i], s); th.append(b);
    } else th.append(DAYS[i], s);
    hr.append(th);
  });

  const tb = t.createTBody();
  const order = ids.slice().sort((a, b) => (a === meId ? -1 : b === meId ? 1 : nameOf(a).localeCompare(nameOf(b), "fr")));
  const shown = order.filter((u) => u === meId || dates.some((d) => { const x = dayOf(u, iso(d)); return x && (x.aller || x.retour); }));
  if (meId && !shown.includes(meId)) shown.unshift(meId);
  shown.forEach((u) => {
    const r = tb.insertRow(); if (u === meId) r.className = "mine";
    const c0 = r.insertCell(); c0.className = "who";
    c0.append(avatar(riders[u]?.name || ls.get(`velotaf:name:${code}`)), document.createTextNode(nameOf(u)));
    dates.forEach((d) => {
      const di = iso(d), x = dayOf(u, di) || {}, past = di < tIso;
      const el = document.createElement(u === meId && !past ? "button" : "div");
      el.className = "cell" + (past ? " past" : "");
      if (el.tagName === "BUTTON") { el.type = "button"; el.dataset.date = di; el.setAttribute("aria-label", `Mon trajet du ${fmtLong(d)}`); }
      if (x.aller || x.retour) {
        const tips = [];
        for (const [leg, l, word] of [["aller", "A", "Aller"], ["retour", "R", "Retour"]]) if (x[leg]) {
          const at = x[`${leg}At`], p = document.createElement("span"); p.className = "pip";
          const moved = leg === "aller" && x.allerFrom && x.allerFrom !== cfg.meet;
          p.textContent = (at && at !== cfg[leg] ? `${l} ${at}` : l) + (moved ? " •" : "");
          el.append(p); tips.push(`${word} à ${timeOf(x, leg)}${moved ? ` depuis ${x.allerFrom}` : ""}`);
        }
        el.title = tips.join(" · ");
      } else el.textContent = "—";
      r.insertCell().append(el);
    });
  });

  const fr = t.createTFoot().insertRow(); fr.insertCell();
  dates.forEach((d) => {
    const di = iso(d); let a = 0, rr = 0;
    ids.forEach((u) => { const x = dayOf(u, di); if (x?.aller) a++; if (x?.retour) rr++; });
    const c = fr.insertCell(); c.textContent = `${a}↗ ${rr}↙`; c.title = `${a} à l'aller, ${rr} au retour`;
  });
}

function renderFeed(ids) {
  const since = Date.now() - POST_TTL;
  const all = [];
  ids.forEach((u) => (riders[u]?.posts || []).forEach((p) => { if (p && p.t > since) all.push({ ...p, u }); }));
  all.sort((a, b) => b.t - a.t);
  renderUnread(all);
  const ul = $("feed"); ul.replaceChildren();
  if (!all.length) { const li = document.createElement("li"); li.className = "empty"; li.textContent = "Pas d'annonce. Prévenez ici en cas de retard ou d'absence."; ul.append(li); return; }
  all.slice(0, 30).forEach((p) => {
    const li = document.createElement("li"); li.className = "post" + (p.alert ? " alert" : "");
    const body = document.createElement("div");
    const meta = document.createElement("div"); meta.className = "meta";
    const w = new Date(p.t);
    meta.textContent = `${nameOf(p.u)} · ${iso(w) === todayIso() ? "" : w.toLocaleDateString("fr-FR", { weekday: "short" }) + " "}${pad(w.getHours())}:${pad(w.getMinutes())}`;
    const txt = document.createElement("div"); txt.className = "txt"; txt.textContent = String(p.text || "");
    body.append(meta, txt); li.append(avatar(riders[p.u]?.name), body); ul.append(li);
  });
}

export function monthTrips(ridersMap, now) {
  const prefix = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-`, t = iso(now);
  let trips = 0;
  for (const r of Object.values(ridersMap)) for (const [k, v] of Object.entries(r.days || {})) {
    if (k.startsWith(prefix) && k <= t) { if (v.aller) trips++; if (v.retour) trips++; }
  }
  return trips;
}

// ---------- Badges de récompense ----------
export const BADGES = [
  { km: 100, name: "100 km", tier: "bronze" },
  { km: 500, name: "500 km", tier: "argent" },
  { km: 1000, name: "1 000 km", tier: "or" },
];
/** Kilomètres parcourus par une personne depuis son inscription : archive + trajets passés encore en mémoire. */
export function totalKm(r, km, now = new Date()) {
  const t = iso(now);
  let legs = 0;
  for (const [k, v] of Object.entries(r?.days || {})) if (k <= t && v) legs += (v.aller ? 1 : 0) + (v.retour ? 1 : 0);
  return (Number(r?.kmArch) || 0) + legs * km;
}
const fmtKm = (n) => Math.round(n).toLocaleString("fr-FR");

function medal(b, earned) {
  const el = document.createElement("div"); el.className = `medal ${b.tier}` + (earned ? " earned" : "");
  el.setAttribute("role", "img"); el.setAttribute("aria-label", `Badge ${b.name}${earned ? " obtenu" : " pas encore obtenu"}`);
  const n = document.createElement("strong"); n.textContent = b.km >= 1000 ? `${b.km / 1000}k` : String(b.km);
  const u = document.createElement("small"); u.textContent = "km";
  el.append(n, u); return el;
}

function renderBadges() {
  const km = Number(cfg.km) || 0;
  $("rewards-panel").hidden = !km;
  if (!km || !meId) return;
  const mine = totalKm(riders[meId], km);
  const box = $("my-medals"); box.replaceChildren(...BADGES.map((b) => medal(b, mine >= b.km)));
  const next = BADGES.find((b) => mine < b.km);
  $("my-km").textContent = fmtKm(mine);
  $("next-badge").textContent = next ? `Encore ${fmtKm(next.km - mine)} km pour le badge ${next.name}.` : "Tous les badges obtenus. Chapeau !";
  const prev = next ? (BADGES[BADGES.indexOf(next) - 1]?.km || 0) : 1, goal = next ? next.km : 1;
  $("badge-bar").style.width = `${next ? Math.min(100, ((mine - prev) / (goal - prev)) * 100) : 100}%`;
  // Bravo quand un nouveau badge est atteint (une fois par badge et par appareil)
  const got = BADGES.filter((b) => mine >= b.km).length, seenKey = `velotaf:badges:${code}:${meId}`;
  const seen = Number(ls.get(seenKey) ?? -1);
  if (seen >= 0 && got > seen) { $("badge-bravo").hidden = false; $("badge-bravo").textContent = `🎉 Bravo ! Nouveau badge : ${BADGES[got - 1].name}.`; }
  if (got !== seen) ls.set(seenKey, String(got));
  // Le groupe
  const list = $("group-medals"); list.replaceChildren();
  Object.entries(riders).map(([id, r]) => ({ id, r, t: totalKm(r, km) })).filter((x) => x.t > 0).sort((a, b) => b.t - a.t).forEach(({ id, r, t }) => {
    const li = document.createElement("li");
    const s = document.createElement("span"); s.className = "who"; s.textContent = id === meId ? `${r.name || "Moi"} (vous)` : (r.name || "Cycliste");
    const m = document.createElement("span"); m.className = "mini";
    BADGES.filter((b) => t >= b.km).forEach((b) => { const d = document.createElement("span"); d.className = `dot ${b.tier}`; d.title = `Badge ${b.name}`; d.textContent = b.km >= 1000 ? "1k" : b.km; m.append(d); });
    const k = document.createElement("span"); k.className = "km mono"; k.textContent = `${fmtKm(t)} km`;
    li.append(avatar(r.name), s, m, k); list.append(li);
  });
  if (!list.children.length) { const li = document.createElement("li"); li.className = "empty"; li.textContent = "Aucun trajet encore. Le premier tour de roue compte !"; list.append(li); }
}

function renderStats() {
  const trips = monthTrips(riders, new Date());
  const km = trips * (Number(cfg.km) || 0);
  $("s-trips").textContent = trips;
  $("s-km").textContent = Math.round(km).toLocaleString("fr-FR");
  $("s-co2").textContent = `${Math.round(km * 0.2).toLocaleString("fr-FR")} kg`;
  renderBadges();
}

// ---------- Écriture de mon document (une écriture à la fois) ----------
let pending = null, writing = false, timer = null;

function myDoc() {
  const cur = riders[meId] || {};
  return {
    name: cur.name || ls.get(`velotaf:name:${code}`) || "Cycliste", days: { ...(cur.days || {}) }, posts: (cur.posts || []).slice(),
    ...(cur.ownerHash ? { ownerHash: cur.ownerHash } : {}), kmArch: Number(cur.kmArch) || 0, uids: ownersOf(cur),
  };
}

export function prune(d, now = new Date(), km = Number(cfg.km) || 0) {
  // 35 jours d'historique suffisent pour les statistiques du mois et gardent le document
  // sous la limite de 80 jours fixée par les règles Firestore, même avec beaucoup de jours à venir.
  const cutoff = iso(addDays(now, -35));
  for (const k of Object.keys(d.days)) {
    const v = d.days[k];
    // Les trajets effacés de l'historique restent comptés dans le total de kilomètres (badges)
    if (k < cutoff && v) d.kmArch = (Number(d.kmArch) || 0) + ((v.aller ? 1 : 0) + (v.retour ? 1 : 0)) * km;
    if (k < cutoff || !v || (!v.aller && !v.retour)) delete d.days[k];
  }
  const since = now.getTime() - POST_TTL;
  d.posts = d.posts.filter((p) => p.t > since).slice(-20);
  return d;
}

function stage(d, immediate) {
  d = prune(d);
  riders = { ...riders, [meId]: { ...d, updatedAt: Date.now() } };
  pending = { id: meId, data: d }; render();
  clearTimeout(timer); timer = setTimeout(flush, immediate ? 0 : 500);
}

async function flush() {
  if (writing || !pending) return;
  writing = true;
  const { id, data } = pending; pending = null;
  try { await store.saveRider(id, { ...data, updatedAt: Date.now() }); if (isConfigured) banner(null); }
  catch (e) { banner(`Enregistrement impossible : ${explain(e)}`, true); console.error(e); }
  writing = false;
  if (pending) flush();
}

function setDay(date, patch) {
  const d = myDoc(); const prev = d.days[date] || {};
  const next = { aller: !!(patch.aller ?? prev.aller), retour: !!(patch.retour ?? prev.retour) };
  for (const leg of ["aller", "retour"]) {
    const k = `${leg}At`, at = k in patch ? patch[k] : prev[k];
    if (next[leg] && at && /^\d\d:\d\d$/.test(at) && at !== cfg[leg]) next[k] = at;
  }
  const from = String(("allerFrom" in patch ? patch.allerFrom : prev.allerFrom) || "").trim().slice(0, 100);
  if (next.aller && from && from !== cfg.meet) next.allerFrom = from;
  d.days[date] = next; stage(d);
}

function post(text, alert) {
  text = String(text || "").trim().slice(0, 200);
  if (!text) return;
  const d = myDoc(); d.posts.push({ t: Date.now(), text, alert: !!alert }); stage(d, true);
}

// ---------- Événements ----------
for (const k of ["aller", "retour"]) {
  $(`me-${k}`).addEventListener("click", () => {
    const rd = iso(rideDay), cur = dayOf(meId, rd) || {};
    setDay(rd, { [k]: !cur[k] });
  });
}

for (const leg of ["aller", "retour"]) {
  $(`me-${leg}-at`).addEventListener("change", (e) => { if (e.target.value) setDay(iso(rideDay), { [`${leg}At`]: e.target.value }); });
  $(`${leg}-slots`).addEventListener("click", (e) => { const b = e.target.closest("button[data-time]"); if (b) setDay(iso(rideDay), { [`${leg}At`]: b.dataset.time }); });
}

$("me-aller-from").addEventListener("change", (e) => setDay(iso(rideDay), { allerFrom: e.target.value }));
$("aller-places").addEventListener("click", (e) => { const b = e.target.closest("button[data-place]"); if (b) setDay(iso(rideDay), { allerFrom: b.dataset.place }); });

// Éditeur d'un jour, ouvert en touchant une de mes cases dans la grille
let editDay = null;
function renderEditor() {
  const ed = $("day-editor");
  if (!editDay || editDay < todayIso()) { ed.hidden = true; editDay = null; return; }
  ed.hidden = false;
  const x = dayOf(meId, editDay) || {};
  $("ed-title").textContent = fmtLong(fromIso(editDay)).replace(/^./, (c) => c.toUpperCase());
  for (const leg of ["aller", "retour"]) {
    $(`ed-${leg}`).setAttribute("aria-pressed", x[leg] ? "true" : "false");
    $(`ed-${leg}-f`).hidden = !x[leg];
    const inp = $(`ed-${leg}-at`);
    if (document.activeElement !== inp) inp.value = x[leg] ? x[`${leg}At`] || cfg[leg] || "" : "";
  }
  $("ed-from-f").hidden = !x.aller;
  $("ed-from").placeholder = cfg.meet || "Point de rendez-vous";
  if (document.activeElement !== $("ed-from")) $("ed-from").value = x.aller ? x.allerFrom || cfg.meet || "" : "";
  document.querySelectorAll("#week button.cell").forEach((c) => c.classList.toggle("editing", c.dataset.date === editDay));
}
$("week").addEventListener("click", (e) => {
  const b = e.target.closest("button.cell"); if (!b) return;
  editDay = editDay === b.dataset.date ? null : b.dataset.date;
  // Un jour vide s'ouvre avec l'aller et le retour cochés, à modifier ensuite
  if (editDay) { const x = dayOf(meId, editDay); if (!x || (!x.aller && !x.retour)) setDay(editDay, { aller: true, retour: true }); }
  renderEditor();
});
$("ed-close").addEventListener("click", () => { editDay = null; renderEditor(); });
for (const leg of ["aller", "retour"]) {
  $(`ed-${leg}`).addEventListener("click", () => { const x = dayOf(meId, editDay) || {}; setDay(editDay, { [leg]: !x[leg] }); });
  $(`ed-${leg}-at`).addEventListener("change", (e) => { if (e.target.value) setDay(editDay, { [`${leg}At`]: e.target.value }); });
}
$("ed-from").addEventListener("change", (e) => setDay(editDay, { allerFrom: e.target.value }));
// Choix du jour réglé dans la carte du haut
// ---------- Onglets ----------
const TABS = ["trajet", "semaine", "discussion"];
let tab = TABS.includes(ls.get("velotaf:tab")) ? ls.get("velotaf:tab") : "trajet";
function showTab(t, focus = false) {
  tab = TABS.includes(t) ? t : "trajet"; ls.set("velotaf:tab", tab);
  for (const x of TABS) {
    const b = $(`tab-${x}`), on = x === tab;
    b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; $(`pane-${x}`).hidden = !on;
    if (on && focus) b.focus();
  }
  if (meId) render();
}
for (const x of TABS) $(`tab-${x}`).addEventListener("click", () => showTab(x));
document.querySelector(".tabs").addEventListener("keydown", (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return;
  e.preventDefault(); showTab(TABS[(TABS.indexOf(tab) + d + TABS.length) % TABS.length], true);
});
/** Pastille « Discussion » : messages des autres arrivés depuis la dernière visite de l'onglet. */
function renderUnread(all) {
  const key = `velotaf:seen:${code}`;
  if (tab === "discussion" && !$("view-main").hidden) ls.set(key, String(Date.now()));
  const seen = Number(ls.get(key)) || 0;
  const n = all.filter((p) => p.u !== meId && p.t > seen).length;
  $("unread").hidden = !n; $("unread").textContent = n > 9 ? "9+" : String(n);
  $("unread").setAttribute("aria-label", `${n} nouveau${n > 1 ? "x" : ""} message${n > 1 ? "s" : ""}`);
}

function pickDay(di) { pickedDay = di; render(); }
function stepDay(n) { pickDay(iso(addDays(rideDay, n))); }
$("day-prev").addEventListener("click", () => stepDay(-1));
$("day-next").addEventListener("click", () => stepDay(1));
$("day-reset").addEventListener("click", () => pickDay(null));
$("week").addEventListener("click", (e) => {
  const b = e.target.closest("button.daybtn"); if (!b) return;
  pickDay(b.dataset.day); showTab("trajet");
  $("today-h").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
});
$("wk-prev").addEventListener("click", () => { weekOffset--; render(); });
$("wk-next").addEventListener("click", () => { weekOffset++; render(); });

$("post-form").addEventListener("submit", (e) => { e.preventDefault(); post($("post-text").value); $("post-text").value = ""; });
$("quick").addEventListener("click", (e) => { const b = e.target.closest("button[data-msg]"); if (b) post(b.dataset.msg, b.dataset.alert); });

$("btn-copy").addEventListener("click", async () => {
  const link = inviteLink();
  try { await navigator.clipboard.writeText(link); $("btn-copy").textContent = "Copié"; }
  catch {
    // Presse-papiers refusé : on affiche le lien complet pour qu'il puisse être copié à la main
    $("share-link").textContent = link;
    const r = document.createRange(); r.selectNodeContents($("share-link")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); $("btn-copy").textContent = "Sélectionné";
  }
  setTimeout(() => { $("btn-copy").textContent = "Copier"; }, 1800);
});
$("btn-switch").addEventListener("click", () => { clearTimeout(timer); flush(); ls.del(`velotaf:me:${code}`); meId = null; showWho(); });

// Réglages (réservés aux administrateurs ; les règles Firestore le vérifient aussi)
/** Un groupe sans liste d'administrateurs (créé avant cette fonction) reste modifiable par tous. */
function isAdmin() { return !!store && (!Array.isArray(cfg.admins) || cfg.admins.includes(store.uid)); }

/** Administrateurs cochés, plus ceux qui ne correspondent à aucune fiche (appareil passé par le code administrateur). */
function adminsFromForm() {
  const boxes = [...$("cfg-admins").querySelectorAll("input")];
  const listed = new Set(boxes.flatMap((c) => c.value.split(",")));
  const checked = boxes.filter((c) => c.checked).flatMap((c) => c.value.split(","));
  const others = (Array.isArray(cfg.admins) ? cfg.admins : []).filter((u) => !listed.has(u));
  return [...new Set([store.uid, ...checked, ...others])].slice(0, 10);
}

function renderAdmins() {
  const box = $("cfg-admins"); box.replaceChildren();
  const admins = new Set(Array.isArray(cfg.admins) ? cfg.admins : [store.uid]);
  Object.entries(riders).sort((a, b) => (a[1].name || "").localeCompare(b[1].name || "", "fr")).forEach(([id, r]) => {
    const own = ownersOf(r); if (!own.length) return;
    // Une personne peut avoir plusieurs appareils : la case les nomme tous administrateurs
    const lab = document.createElement("label"); lab.className = "admin-opt";
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.value = own.join(","); cb.checked = own.some((u) => admins.has(u));
    const mine = own.includes(store.uid);
    if (mine) { cb.checked = true; cb.disabled = true; }
    const s = document.createElement("span"); s.textContent = mine ? `${r.name || "Moi"} (vous)` : (r.name || "Cycliste");
    lab.append(cb, avatar(r.name), s); box.append(lab);
  });
}

function renderLocks() {
  const box = $("cfg-locks"); box.replaceChildren();
  const ids = Object.keys(riders).filter((id) => id !== meId).sort((a, b) => nameOf(a).localeCompare(nameOf(b), "fr"));
  for (const id of ids) {
    const r = riders[id], row = document.createElement("div"); row.className = "admin-opt";
    const s = document.createElement("span"); s.textContent = r.name || "Cycliste";
    row.append(avatar(r.name), s);
    if (ownersOf(r).length) {
      const b = document.createElement("button"); b.type = "button"; b.className = "ghost small"; b.textContent = "Libérer";
      b.addEventListener("click", async () => {
        if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Confirmer ?"; setTimeout(() => { delete b.dataset.confirm; b.textContent = "Libérer"; }, 4000); return; }
        b.disabled = true; b.textContent = "…";
        try { const { ownerHash: _h, ...rest } = r; await store.saveRider(id, { ...rest, updatedAt: Date.now() }, { owners: [] }); }
        catch (err) { b.disabled = false; b.textContent = "Libérer"; $("cfg-status").className = "status err"; $("cfg-status").textContent = `Impossible de libérer : ${explain(err)}`; }
      });
      row.append(b);
    } else { const f = document.createElement("span"); f.className = "hint"; f.textContent = "libre"; row.append(f); }
    box.append(row);
  }
  if (!ids.length) { const e = document.createElement("span"); e.className = "hint"; e.textContent = "Personne d'autre pour l'instant."; box.append(e); }
}

function renderAdminCode() {
  const has = !!cfg.adminHash;
  $("cfg-acode-info").textContent = freshAdminCode
    ? "Notez ce code et gardez-le pour vous (gestionnaire de mots de passe, papier). Il n'est affiché qu'une fois. Sur un nouveau téléphone, il vous rend vos droits d'administrateur."
    : has ? "Un code administrateur existe. Il permet de retrouver vos droits sur un nouveau téléphone (« Administrateur sur un nouvel appareil ? »). Perdu ? Remplacez-le."
    : "Aucun code administrateur. Créez-en un : sans lui, changer de téléphone fait perdre les droits d'administrateur.";
  $("cfg-acode-box").hidden = !freshAdminCode;
  $("cfg-acode").textContent = freshAdminCode || "";
  $("cfg-acode-new").textContent = has ? "Remplacer le code administrateur" : "Créer un code administrateur";
}
$("cfg-acode-new").addEventListener("click", async () => {
  const b = $("cfg-acode-new"), st = $("cfg-status");
  if (cfg.adminHash && !b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Confirmer : l'ancien code ne marchera plus"; setTimeout(() => { delete b.dataset.confirm; renderAdminCode(); }, 4000); return; }
  delete b.dataset.confirm; b.disabled = true;
  const codeTxt = newAdminCode();
  try {
    await store.saveGroup({ ...cfg, adminHash: await sha256hex(normAdminCode(codeTxt)) });
    freshAdminCode = codeTxt; cfg = { ...cfg, adminHash: await sha256hex(normAdminCode(codeTxt)) }; renderAdminCode();
  } catch (err) { st.className = "status err"; st.textContent = `Impossible de créer le code : ${explain(err)}`; console.error(err); }
  finally { b.disabled = false; }
});
$("cfg-acode-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("cfg-acode").textContent); $("cfg-acode-copy").textContent = "Copié"; }
  catch { const r = document.createRange(); r.selectNodeContents($("cfg-acode")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  setTimeout(() => { $("cfg-acode-copy").textContent = "Copier"; }, 1800);
});

function openConfig() {
  if (!isAdmin()) return;
  renderAdmins(); renderLocks(); renderAdminCode();
  $("cfg-name").value = cfg.name || ""; $("cfg-meet").value = cfg.meet || "";
  $("cfg-aller").value = cfg.aller || "08:00"; $("cfg-retour").value = cfg.retour || "17:45";
  $("cfg-km").value = cfg.km || ""; $("cfg-dest").value = cfg.dest || ""; $("cfg-route").value = cfg.route || "";
  $("cfg-status").textContent = ""; $("config-panel").hidden = false; $("cfg-meet").focus();
}
$("btn-config").addEventListener("click", openConfig);
$("cfg-cancel").addEventListener("click", () => { $("config-panel").hidden = true; freshAdminCode = null; });
$("cfg-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const data = {
    name: $("cfg-name").value.trim() || "Vélotaf", meet: $("cfg-meet").value.trim(),
    aller: $("cfg-aller").value, retour: $("cfg-retour").value,
    km: Math.min(200, Math.max(0, Number($("cfg-km").value) || 0)),
    dest: $("cfg-dest").value.trim(), route: $("cfg-route").value.trim(), createdAt: cfg.createdAt || Date.now(),
    admins: adminsFromForm(),
    ...(cfg.adminHash ? { adminHash: cfg.adminHash } : {}),
  };
  const st = $("cfg-status"); st.className = "status"; st.textContent = "Enregistrement…";
  try { await store.saveGroup(data); st.textContent = "Enregistré."; setTimeout(() => { $("config-panel").hidden = true; }, 700); }
  catch (err) { st.className = "status err"; st.textContent = `Refusé : seuls les administrateurs du groupe peuvent modifier les réglages.`; console.error(err); }
});

// Mise en place du groupe (une seule fois, par la première personne : elle en devient administratrice)
$("create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = $("create-status"), btn = e.submitter || $("create-form").querySelector("button[type=submit]");
  const groupName = $("create-name").value.trim().slice(0, 60), myName = $("create-me").value.trim().slice(0, 40);
  const pass = $("create-pass").value, pass2 = $("create-pass2").value;
  const fail = (msg) => { st.className = "status err"; st.textContent = msg; };
  if (!groupName || !myName) return fail("Indiquez le nom du groupe et votre prénom.");
  if (pass.trim().length < MIN_PASS_LENGTH) return fail(`Le code d'accès doit faire au moins ${MIN_PASS_LENGTH} caractères.`);
  if (pass !== pass2) return fail("Les deux codes d'accès ne sont pas identiques.");
  if (sameName(pass) === sameName(groupName)) return fail("Le code d'accès ne doit pas être le nom du groupe.");
  st.className = "status"; st.textContent = "Création…"; btn.disabled = true;
  try {
    const newSecret = await deriveKey(pass), newCode = placeOfKey(newSecret);
    const s = await openStore(newCode, newSecret);
    if (await s.getGroup()) { btn.disabled = false; return fail("Un groupe utilise déjà ce code d'accès. Entrez-le dans « J'ai déjà le code d'accès »."); }
    const meIdNew = await createProtectedGroup(s, groupName, myName);
    ls.set("velotaf:key", newSecret);
    ls.set(`velotaf:me:${newCode}`, meIdNew); ls.set(`velotaf:name:${newCode}`, myName);
    ls.set(`velotaf:firstrun:${newCode}`, "1");
    $("create-pass").value = $("create-pass2").value = "";
    btn.disabled = false; st.textContent = "";
    boot();
  } catch (err) { btn.disabled = false; fail(`Création impossible : ${explain(err)}`); console.error(err); }
});
// Identité
function showWho() {
  show("view-who");
  const list = $("who-list"); list.replaceChildren();
  Object.keys(riders).sort((a, b) => nameOf(a).localeCompare(nameOf(b), "fr")).forEach((id) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "chip";
    const s = document.createElement("span"); s.textContent = riders[id].name || "Cycliste";
    b.append(avatar(riders[id].name), s);
    if (lockedByOther(id) && ls.get(pkKey(id))) {
      // Mon prénom, pris entre-temps sur mon autre appareil (Safari / icône de l'écran d'accueil) : un toucher le reprend
      b.title = "Votre prénom est ouvert sur un autre de vos appareils : touchez pour le reprendre ici";
      b.addEventListener("click", () => reclaim(id));
    } else if (lockedByOther(id) && isAdmin()) {
      // Un administrateur peut reprendre un prénom verrouillé (le sien, après un changement de téléphone)
      const l = document.createElement("span"); l.className = "lock"; l.textContent = "🔒"; b.append(l);
      b.title = "Verrouillé sur un autre appareil : toucher deux fois pour le reprendre ici";
      b.addEventListener("click", () => {
        if (!b.dataset.confirm) { b.dataset.confirm = "1"; s.textContent = `Reprendre ${riders[id].name || "ce prénom"} ici ?`; setTimeout(() => { delete b.dataset.confirm; s.textContent = riders[id]?.name || "Cycliste"; }, 4000); return; }
        claim(id, true);
      });
    } else if (lockedByOther(id)) {
      b.disabled = true; b.classList.add("locked"); b.title = "Prénom utilisé sur un autre appareil";
      const l = document.createElement("span"); l.className = "lock"; l.textContent = "🔒"; l.setAttribute("aria-label", "verrouillé"); b.append(l);
    } else b.addEventListener("click", () => claim(id));
    list.append(b);
  });
  $("who-admin").hidden = isAdmin() || !cfg.adminHash;
  if (Object.keys(riders).some(lockedByOther) && !isAdmin()) {
    const h = document.createElement("p"); h.className = "hint who-hint";
    h.textContent = "🔒 Prénom utilisé sur un autre appareil. C'est le vôtre ? Ouvrez votre lien personnel (bouton « Mon lien perso » sur votre autre appareil), ou demandez à un administrateur de le libérer.";
    list.append(h);
  }
  if (!list.children.length) { const e = document.createElement("span"); e.className = "empty"; e.textContent = "Personne dans le groupe pour l'instant. Ajoutez votre prénom."; list.append(e); }
}
/** Fiche verrouillée par un autre appareil que celui-ci. */
const lockedByOther = (id) => { const o = ownersOf(riders[id]); return !!(store && o.length && !o.includes(store.uid)); };

/** Reprend une fiche existante sur cet appareil ; une fiche libre est d'abord verrouillée à son nom. */
async function claim(id, force = false) {
  const st = $("who-status");
  if (claiming) return;
  if (!ownersOf(riders[id]).length || force) {
    claiming = true;
    st.className = "status"; st.textContent = "Un instant…";
    try {
      const r = riders[id], pk = newPersonalKey();
      const data = { name: r.name || "Cycliste", days: r.days || {}, posts: r.posts || [], kmArch: Number(r.kmArch) || 0, ownerHash: await sha256hex(pk), updatedAt: Date.now() };
      await store.saveRider(id, data);
      ls.set(pkKey(id), pk);
      riders = { ...riders, [id]: { ...data, uids: [store.uid] } };
    }
    catch (err) { st.className = "status err"; st.textContent = `Impossible de prendre ce prénom : ${explain(err)}`; console.error(err); return; }
    finally { claiming = false; }
    st.textContent = "";
  }
  ls.set(`velotaf:me:${code}`, id); ls.set(`velotaf:name:${code}`, riders[id]?.name || "");
  enterMain(id);
}

$("who-admin").addEventListener("click", () => { $("admin-form").hidden = false; $("who-admin").hidden = true; $("admin-code").focus(); });
$("admin-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = $("admin-status"), btn = $("admin-form").querySelector("button");
  const proof = normAdminCode($("admin-code").value);
  if (!cfg.adminHash || (await sha256hex(proof)) !== cfg.adminHash) { st.className = "status err"; st.textContent = "Code administrateur incorrect."; return; }
  st.className = "status"; st.textContent = "Vérification…"; btn.disabled = true;
  try {
    await store.claimAdmin(proof);
    $("admin-code").value = ""; $("admin-form").hidden = true;
    st.textContent = "Vous êtes administrateur sur cet appareil. Touchez deux fois votre prénom 🔒 pour le reprendre ici.";
  } catch (err) { st.className = "status err"; st.textContent = `Refusé : ${explain(err)}`; console.error(err); }
  finally { btn.disabled = false; }
});

let joining = false;
$("who-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (joining) return; // évite un double envoi (double clic) qui créerait deux fois la même personne
  const st = $("who-status"); st.className = "status"; st.textContent = "";
  const name = $("who-name").value.trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) { st.className = "status err"; st.textContent = "Indiquez votre prénom."; return; }
  // Prénom déjà présent dans le groupe : on reprend cette personne au lieu de créer un doublon
  const existing = Object.keys(riders).find((id) => sameName(riders[id].name) === sameName(name));
  if (existing) {
    if (lockedByOther(existing)) { st.className = "status err"; st.textContent = `« ${riders[existing].name} » est déjà utilisé sur un autre appareil. Si c'est vous, demandez à un administrateur de libérer ce prénom.`; return; }
    $("who-name").value = ""; claim(existing); return;
  }
  joining = true; const btn = $("who-form").querySelector("button"); btn.disabled = true; st.textContent = "Inscription…";
  const id = randomId(16);
  try {
    const pk = newPersonalKey();
    await store.saveRider(id, { name, days: {}, posts: [], kmArch: 0, ownerHash: await sha256hex(pk), updatedAt: Date.now() });
    ls.set(pkKey(id), pk);
    ls.set(`velotaf:me:${code}`, id); ls.set(`velotaf:name:${code}`, name);
    $("who-name").value = ""; st.textContent = "";
    enterMain(id);
  } catch (err) { st.className = "status err"; st.textContent = `Inscription impossible : ${explain(err)}`; console.error(err); }
  finally { joining = false; btn.disabled = false; }
});

function enterMain(id) {
  meId = id;
  $("me-name").textContent = riders[id]?.name || ls.get(`velotaf:name:${code}`) || "";
  // Le lien contient la clé d'accès : on ne l'affiche pas en entier à l'écran
  $("share-link").textContent = `${location.host}${location.pathname}#cle=••••••`;
  show("view-main");
  showTab(tab);
  ensurePersonalKey();
  if (ls.get(`velotaf:firstrun:${code}`)) { ls.del(`velotaf:firstrun:${code}`); openConfig(); }
}

// ---------- Accès au groupe ----------
/** Clé secrète du groupe calculée à partir du code d'accès (PBKDF2-SHA-256) : 64 caractères hexadécimaux. */
export async function deriveKey(pass) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(pass.trim()), "PBKDF2", false, ["deriveBits"]);
  // 256 bits : les 128 premiers donnent l'emplacement du groupe, l'ensemble sert de clé de chiffrement
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(KEY_SALT), iterations: KEY_ITERATIONS }, base, 256);
  return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
}
const inviteLink = () => `${location.origin}${location.pathname}#cle=${secret}`;
/** Emplacement du groupe dans la base : la première moitié de la clé, qui ne permet pas de déchiffrer. */
const placeOfKey = (k) => k.slice(0, 32);
const KEY_RE = /^[0-9a-f]{64}$/;

/**
 * Crée le groupe protégé. Si cet appareil administrait l'ancien groupe sans code d'accès,
 * reprend ses réglages et ses inscriptions, puis vide l'ancien emplacement (visible de tous).
 * Renvoie l'identifiant de la personne qui crée le groupe.
 */
async function createProtectedGroup(s, groupName, myName) {
  let old = null, oldRiders = {}, legacy = null;
  try {
    legacy = await openStore(LEGACY_GROUP_CODE);
    old = await legacy.getGroup();
    if (old && Array.isArray(old.admins) && old.admins.includes(legacy.uid)) oldRiders = await legacy.getRiders();
    else old = null;
  } catch (err) { old = null; console.warn("Ancien groupe illisible, création d'un groupe vide", err); }

  const now = Date.now();
  const base = { meet: "", aller: "08:00", retour: "17:45", km: 0, dest: "", route: "" };
  const keep = old ? Object.fromEntries(Object.keys(base).map((k) => [k, old[k] ?? base[k]])) : base;
  freshAdminCode = newAdminCode();
  await s.saveGroup({ ...keep, name: groupName, createdAt: now, admins: [s.uid], adminHash: await sha256hex(normAdminCode(freshAdminCode)) });

  let meIdNew = null;
  for (const [id, r] of Object.entries(oldRiders)) {
    const mine = ownersOf(r).includes(s.uid);
    if (mine) meIdNew = id;
    await s.saveRider(id, { name: mine ? myName : r.name || "Cycliste", days: r.days || {}, posts: r.posts || [], updatedAt: now }, { owners: ownersOf(r) });
  }
  if (!meIdNew) { meIdNew = randomId(16); await s.saveRider(meIdNew, { name: myName, days: {}, posts: [], updatedAt: now }); }

  if (old) {
    // Vide l'ancien emplacement : plus de prénoms, de trajets ni d'annonces lisibles sans code
    for (const id of Object.keys(oldRiders)) await legacy.saveRider(id, { name: "—", days: {}, posts: [], updatedAt: now }, { owners: [] });
    await legacy.saveGroup({ ...base, name: "Groupe déplacé", createdAt: old.createdAt || now, admins: old.admins });
  }
  return meIdNew;
}

$("lock-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const st = $("lock-status"), btn = $("lock-form").querySelector("button");
  const pass = $("lock-pass").value;
  if (!pass.trim()) { st.className = "status err"; st.textContent = "Entrez le code d'accès."; return; }
  // Un lien d'invitation ou un lien personnel collé ici fonctionne aussi
  const pasted = parseLink(pass.trim().replace(/^[^#]*/, ""));
  if (pasted && KEY_RE.test(pasted.key)) { $("lock-pass").value = ""; history.replaceState(null, "", location.pathname + pass.trim().replace(/^[^#]*/, "")); boot(); return; }
  st.className = "status"; st.textContent = "Vérification…"; btn.disabled = true;
  try {
    const key = await deriveKey(pass);
    const s = await openStore(placeOfKey(key), key);
    if (!(await s.getGroup())) { st.className = "status err"; st.textContent = "Code d'accès incorrect."; return; }
    ls.set("velotaf:key", key); $("lock-pass").value = ""; st.textContent = "";
    boot();
  } catch (err) { st.className = "status err"; st.textContent = `Vérification impossible : ${explain(err)}`; console.error(err); }
  finally { btn.disabled = false; }
});
// Icône de l'écran d'accueil (iPhone) : aide et collage du lien personnel en un toucher
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
$("lock-standalone").hidden = !standalone;
$("btn-paste").addEventListener("click", async () => {
  const st = $("lock-status");
  let txt = "";
  try { txt = (await navigator.clipboard.readText()).trim(); }
  catch { st.className = "status err"; st.textContent = "Collage refusé : touchez le champ ci-dessus, puis « Coller »."; $("lock-pass").focus(); return; }
  const h = txt.replace(/^[^#]*/, ""), link = parseLink(h);
  if (!link || !KEY_RE.test(link.key)) { st.className = "status err"; st.textContent = "Le presse-papiers ne contient pas de lien Vélotaf. Dans Safari, touchez « Mon lien perso », puis revenez."; return; }
  st.textContent = ""; history.replaceState(null, "", location.pathname + h); boot();
});
$("go-create").addEventListener("click", () => { show("view-home"); $("create-name").focus(); });
$("go-lock").addEventListener("click", () => { show("view-lock"); $("lock-pass").focus(); });
$("btn-logout").addEventListener("click", () => {
  const b = $("btn-logout");
  if (!b.dataset.confirm) { b.dataset.confirm = "1"; b.textContent = "Confirmer : quitter le groupe sur cet appareil ?"; setTimeout(() => { delete b.dataset.confirm; b.textContent = "Quitter le groupe sur cet appareil"; }, 4000); return; }
  clearTimeout(timer); flush();
  for (const k of ["me", "name", "firstrun"]) ls.del(`velotaf:${k}:${code}`);
  for (const k of Object.keys(localStorage)) if (k.startsWith(`velotaf:pk:${code}:`)) ls.del(k);
  history.replaceState(null, "", location.pathname); meId = null;
  ls.del("velotaf:key"); delete b.dataset.confirm; b.textContent = "Quitter le groupe sur cet appareil";
  boot();
});

// ---------- Lien personnel ----------
// Chaque fiche porte l'empreinte (ownerHash) d'une clé personnelle gardée sur l'appareil de son propriétaire.
// Le lien personnel la transporte : ouvert sur un autre appareil (ou l'icône de l'écran d'accueil de l'iPhone,
// qui a sa propre mémoire), il reprend le prénom sans passer par un administrateur.
const pkKey = (id) => `velotaf:pk:${code}:${id}`;
const newPersonalKey = () => randomId(24);
function parseLink(hash) {
  const m = String(hash || "").match(/^#cle=([0-9a-f]+)(?:&moi=([A-Za-z0-9]{8,40})\.([A-Za-z0-9]{16,64}))?$/);
  return m ? { key: m[1], me: m[2] ? { id: m[2], pk: m[3] } : null } : null;
}
const personalLink = () => `${location.origin}${location.pathname}#cle=${secret}&moi=${meId}.${ls.get(pkKey(meId))}`;

/** Garde dans la barre d'adresse le lien personnel : un favori ou l'icône de l'écran d'accueil le retiennent. */
function syncAddress() {
  const pk = meId && ls.get(pkKey(meId));
  const want = pk ? `#cle=${secret}&moi=${meId}.${pk}` : "";
  if (location.hash !== want) history.replaceState(null, "", location.pathname + want);
}

/** Ma fiche n'a pas encore de clé personnelle (ou elle est sur un autre appareil) : on en crée une. */
async function ensurePersonalKey() {
  const r = riders[meId]; if (!r || lockedByOther(meId)) return;
  const pk = ls.get(pkKey(meId));
  if (pk && r.ownerHash && (await sha256hex(pk)) === r.ownerHash) { syncAddress(); return; }
  const fresh = newPersonalKey();
  ls.set(pkKey(meId), fresh);
  stage({ ...myDoc(), ownerHash: await sha256hex(fresh) }, true);
  syncAddress();
}

/** Reprend sur cet appareil une fiche verrouillée ailleurs, grâce à la clé personnelle. */
let claiming = false; // une reprise de prénom en cours : les mises à jour intermédiaires ne doivent rien relancer
async function reclaim(id) {
  if (claiming) return;
  const pk = ls.get(pkKey(id)), r = riders[id];
  claiming = true;
  try {
    if (!r.ownerHash || (await sha256hex(pk)) !== r.ownerHash) throw new Error("ce lien personnel n'est plus valable (un nouveau a été créé, ou le prénom a été libéré)");
    await store.claimRider(id, pk);
    await store.saveRider(id, { ...r, updatedAt: Date.now() });
    riders = { ...riders, [id]: { ...r, uids: [...ownersOf(r), store.uid].slice(-5) } };
    ls.set(`velotaf:me:${code}`, id); ls.set(`velotaf:name:${code}`, r.name || "");
    claiming = false; enterMain(id);
  } catch (err) {
    claiming = false;
    ls.del(pkKey(id)); ls.del(`velotaf:me:${code}`); showWho();
    $("who-status").className = "status err"; $("who-status").textContent = `Impossible de reprendre votre prénom : ${explain(err)}`; console.warn(err);
  }
}

$("btn-mylink").addEventListener("click", async () => {
  const b = $("btn-mylink");
  try { await navigator.clipboard.writeText(personalLink()); b.textContent = "Lien copié"; }
  catch { syncAddress(); b.textContent = "Copiez l'adresse de la page"; }
  $("mylink-hint").hidden = false;
  setTimeout(() => { b.textContent = "Mon lien perso"; }, 2500);
});

// ---------- Démarrage ----------
let unsubs = [];
async function boot() {
  unsubs.forEach((u) => u()); unsubs = [];
  $("config-panel").hidden = true;
  cfg = {}; riders = {}; groupLoaded = ridersLoaded = false; meId = null;
  // Lien d'invitation : la clé arrive après #cle= ; on la mémorise puis on l'efface de la barre d'adresse
  // Lien personnel : #cle=…&moi=<fiche>.<clé personnelle> (prénom repris automatiquement sur cet appareil)
  const m = parseLink(location.hash);
  if (m && KEY_RE.test(m.key)) {
    ls.set("velotaf:key", m.key);
    if (m.me) { const loc = placeOfKey(m.key); ls.set(`velotaf:me:${loc}`, m.me.id); ls.set(`velotaf:pk:${loc}:${m.me.id}`, m.me.pk); }
  }
  if (location.hash) history.replaceState(null, "", location.pathname);
  secret = ls.get("velotaf:key");
  renderConfig();
  if (!secret || !KEY_RE.test(secret)) {
    secret = code = null; ls.del("velotaf:key"); show("view-lock");
    if (m) banner("Ce lien d'invitation est ancien ou incomplet. Entrez le code d'accès du groupe.", true);
    else if (isConfigured) banner(null); else demoBanner();
    return;
  }
  code = placeOfKey(secret);

  banner("Chargement du groupe…");
  try { store = await openStore(code, secret); }
  catch (err) { banner(`Impossible de joindre la base de données : ${explain(err)}`, true); console.error(err); return; }

  const slow = setTimeout(() => { if (!groupLoaded) banner("Le groupe ne répond pas encore. Vérifiez votre connexion.", true); }, 10000);
  const onErr = (err) => { clearTimeout(slow); banner(`Accès refusé ou lien invalide (${err?.code || err?.message || err}).`, true); };

  const ready = () => {
    if (!groupLoaded || !ridersLoaded) return;
    clearTimeout(slow);
    if (claiming) return;
    reseal();
    if (isConfigured) banner(null); else demoBanner();
    if (meId && lockedByOther(meId)) {
      // Mon prénom a été libéré puis repris sur un autre appareil
      const meIdWas = meId;
      clearTimeout(timer); pending = null; ls.del(`velotaf:me:${code}`); meId = null; showWho();
      $("who-status").className = "status err";
      $("who-status").textContent = ls.get(pkKey(meIdWas)) ? "Votre prénom a été ouvert sur un autre de vos appareils. Touchez-le pour le reprendre ici." : "Votre prénom est maintenant utilisé sur un autre appareil. Choisissez ou ajoutez votre prénom.";
      return;
    }
    if (meId) { render(); return; }
    const saved = ls.get(`velotaf:me:${code}`);
    if (saved && riders[saved] && lockedByOther(saved) && ls.get(pkKey(saved))) { reclaim(saved); return; }
    if (saved && riders[saved] && !lockedByOther(saved)) { if (!ownersOf(riders[saved]).length) claim(saved); else enterMain(saved); }
    else if (!$("view-who").hidden) showWho();
    else showWho();
  };

  unsubs.push(store.onGroup((g) => {
    groupLoaded = true;
    if (!g) {
      // Clé mémorisée qui ne correspond à aucun groupe (lien incomplet, ou groupe recréé) : on redemande le code
      groupLoaded = false; clearTimeout(slow); ls.del("velotaf:key"); unsubs.forEach((u) => u()); unsubs = [];
      show("view-lock"); banner("Ce lien ou ce code ne correspond à aucun groupe. Entrez le code d'accès.", true); return;
    }
    cfg = g; renderConfig();
    $("btn-config").hidden = $("view-main").hidden || !isAdmin();
    if (!isAdmin()) $("config-panel").hidden = true;
    ready();
  }, onErr));
  unsubs.push(store.onRiders((r) => {
    ridersLoaded = true;
    riders = pending ? { ...r, [pending.id]: { ...(r[pending.id] || {}), ...pending.data } } : r;
    if (!$("view-who").hidden && groupLoaded) showWho();
    if (!$("config-panel").hidden && groupLoaded && isAdmin()) renderLocks();
    ready();
  }, onErr));
}

// Données encore en clair (groupe créé avant le chiffrement) : un administrateur les rechiffre une fois.
const resealed = new Set();
function reseal() {
  if (!isAdmin() || !store) return;
  const jobs = [];
  if (cfg._clear && !resealed.has("groupe")) { resealed.add("groupe"); jobs.push(store.saveGroup(cfg)); }
  for (const [id, r] of Object.entries(riders)) {
    if (!r._clear || resealed.has(id) || id === pending?.id) continue;
    resealed.add(id);
    jobs.push(store.saveRider(id, r, { owners: ownersOf(r) }));
  }
  Promise.all(jobs).catch((err) => console.warn("Rechiffrement incomplet", err));
}

// Infos de cet appareil : pour dépanner un administrateur depuis la console Firebase
function renderInfo(uid) {
  $("di-admin").textContent = (code && uid && Array.isArray(cfg.admins) && cfg.admins.includes(uid)) ? "oui" : "non";
  $("di-uid").textContent = uid || "(pas encore connecté)";
  $("di-group").textContent = code ? `groups / ${code}` : "(aucun groupe sur cet appareil)";
}
$("btn-info").addEventListener("click", async () => {
  const box = $("devinfo"); box.hidden = !box.hidden;
  if (box.hidden) return;
  let uid = store?.uid;
  if (!uid) { try { uid = (await openStore("0".repeat(32))).uid; } catch {} }
  renderInfo(uid);
});
$("devinfo").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]"); if (!b) return;
  const txt = $(b.dataset.copy).textContent.replace(/^groups \/ /, "");
  try { await navigator.clipboard.writeText(txt); b.textContent = "Copié"; } catch { b.textContent = "Sélectionnez"; }
  setTimeout(() => { b.textContent = "Copier"; }, 1800);
});

// Lien d'invitation ouvert alors que le site est déjà affiché
window.addEventListener("hashchange", () => { if (/^#cle=/.test(location.hash)) boot(); });

// Chaque minute : fait disparaître les annonces de plus de 2 h et passe au jour suivant si besoin.
setInterval(() => { if (meId) render(); }, 60e3);
boot();
