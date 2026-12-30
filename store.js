// Accès aux données du groupe.
// Deux implémentations avec la même interface :
//  - Firebase Firestore (quand firebase-config.js est rempli) : partagé entre tous ;
//  - stockage local du navigateur (mode démo) : pour essayer sans configuration.
//
// Interface :
//   uid                        identifiant de cet appareil (connexion anonyme Firebase)
//   getGroup()                 -> Promise<objet | null>
//   saveGroup(data)            -> Promise
//   onGroup(cb)                -> fonction de désabonnement ; cb(objet | null)
//   onRiders(cb)               -> fonction de désabonnement ; cb({ id: objet })
//   getRiders()                -> Promise<{ id: objet }>
//   claimAdmin(proof)          -> Promise ; devient administrateur grâce au code administrateur
//   claimRider(id, proof)      -> Promise ; prouve la propriété d'une fiche (lien personnel) pour la reprendre
//   saveRider(id, data, opts)  -> Promise ; la fiche est verrouillée sur une liste d'appareils (champ uids, 5 au plus).
//                                 Sans opts.owners : les appareils déjà liés (data.uids) plus celui-ci.
//                                 opts.owners = [] : fiche libre ; une autre liste : réservé aux administrateurs.

//
// Chiffrement : quand openStore reçoit la clé secrète du groupe, tout le contenu (nom du groupe, rendez-vous,
// prénoms, trajets, annonces) est chiffré dans le navigateur (AES-256-GCM) avant d'être envoyé.
// Firebase ne stocke qu'un bloc illisible, plus les identifiants anonymes des administrateurs et des appareils,
// dont les règles de sécurité ont besoin.

import { FIREBASE_CONFIG } from "./firebase-config.js?v=13";

// SDK Firebase : version 10.12.2, copiée dans vendor/firebase.

export const isConfigured = Boolean(FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);

export async function openStore(code, secret) {
  const raw = isConfigured ? await firebaseStore(code) : localStore(code);
  return secret ? await encrypted(raw, secret) : raw;
}

/** Appareils liés à une fiche (ancien format : un seul uid). */
export const ownersOf = (r) => (Array.isArray(r?.uids) ? r.uids : r?.uid ? [r.uid] : []);
function ownersFor(cur, uid, opts) {
  if ("owners" in opts) return (opts.owners || []).slice(-5);
  return [...new Set([...(cur || []).filter((u) => u !== uid), uid])].slice(-5);
}

// ---------- Chiffrement ----------
export async function sha256hex(text) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

const enc = new TextEncoder(), dec = new TextDecoder();
const hexBytes = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const toB64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

async function encrypted(raw, secret) {
  const base = await crypto.subtle.importKey("raw", hexBytes(secret), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("velotaf-chiffrement-v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  // Les données sont liées à leur emplacement : un bloc copié vers une autre fiche ne se déchiffre pas.
  const seal = async (obj, where) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(where) }, key, enc.encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return toB64(out);
  };
  const open = async (b64, where) => {
    const u8 = fromB64(b64);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: u8.subarray(0, 12), additionalData: enc.encode(where) }, key, u8.subarray(12));
    return JSON.parse(dec.decode(pt));
  };
  // Lecture : document chiffré, ou ancien document en clair (marqué _clear pour être rechiffré).
  const readGroup = async (g) => {
    if (!g) return null;
    if (typeof g.enc !== "string") return { ...g, _clear: true };
    try { return { ...(await open(g.enc, "groupe")), admins: g.admins, ...(g.adminHash ? { adminHash: g.adminHash } : {}) }; } catch { return null; }
  };
  const readRider = async (id, r) => {
    if (typeof r.enc !== "string") return { ...r, _clear: true };
    try {
      const d = await open(r.enc, `cycliste:${id}`);
      const uids = ownersOf(r);
      return { ...d, ...(uids.length ? { uids } : {}), ...(r.ownerHash ? { ownerHash: r.ownerHash } : {}) };
    } catch { return null; }
  };
  const readRiders = async (all) => {
    const out = {};
    await Promise.all(Object.entries(all).map(async ([id, r]) => { const d = await readRider(id, r); if (d) out[id] = d; }));
    return out;
  };
  // Les notifications arrivent dans l'ordre, le déchiffrement est asynchrone : on ignore un résultat dépassé.
  const ordered = (read, cb) => { let n = 0; return (v) => { const mine = ++n; read(v).then((d) => { if (mine === n) cb(d); }); }; };
  const strip = ({ _clear, uid, uids, admins, adminHash, ownerHash, ...rest }) => rest;

  return {
    kind: raw.kind,
    uid: raw.uid,
    async getGroup() { return readGroup(await raw.getGroup()); },
    async saveGroup(data) {
      return raw.saveGroup({ v: 1, enc: await seal(strip(data), "groupe"), admins: data.admins, ...(data.adminHash ? { adminHash: data.adminHash } : {}) });
    },
    claimAdmin: (proof) => raw.claimAdmin(proof),
    onGroup(cb, onErr) { return raw.onGroup(ordered(readGroup, cb), onErr); },
    onRiders(cb, onErr) { return raw.onRiders(ordered(readRiders, cb), onErr); },
    async getRiders() { return readRiders(await raw.getRiders()); },
    async saveRider(id, data, opts) {
      return raw.saveRider(id, { v: 1, enc: await seal(strip(data), `cycliste:${id}`), ...(data.ownerHash ? { ownerHash: data.ownerHash } : {}), uids: ownersOf(data) }, opts);
    },
    claimRider: (id, proof) => raw.claimRider(id, proof),
  };
}

// Firebase n'est initialisé qu'une fois par page, même si l'on change de groupe.
let firebaseReady = null;
function initFirebase() {
  if (firebaseReady) return firebaseReady;
  firebaseReady = (async () => {
    // SDK hébergé sur le site lui-même (vendor/firebase) : aucune requête vers un CDN de Google.
    const base = new URL("./vendor/firebase", import.meta.url).href;
    const { initializeApp } = await import(`${base}/firebase-app.js`);
    const fsMod = await import(`${base}/firebase-firestore.js`);
    const { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, signInAnonymously, onAuthStateChanged } = await import(`${base}/firebase-auth.js`);
    const app = initializeApp(FIREBASE_CONFIG);
    // Sans module de connexion par fenêtre ou redirection : aucune page Google n'est chargée en arrière-plan.
    const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
    // Connexion anonyme : invisible pour l'utilisateur, elle donne un identifiant stable à cet appareil.
    const user = await new Promise((resolve, reject) => {
      const stop = onAuthStateChanged(auth, (u) => {
        if (u) { stop(); resolve(u); }
        else signInAnonymously(auth).catch((e) => { stop(); reject(e); });
      }, reject);
    });
    return { fs: fsMod.getFirestore(app), fsMod, uid: user.uid };
  })();
  firebaseReady.catch(() => { firebaseReady = null; });
  return firebaseReady;
}

async function firebaseStore(code) {
  const { fs, fsMod, uid } = await initFirebase();
  const { doc, collection, getDoc, getDocs, setDoc, updateDoc, arrayUnion, onSnapshot } = fsMod;
  const groupRef = doc(fs, "groups", code);
  const ridersRef = collection(fs, "groups", code, "riders");

  return {
    kind: "firebase",
    uid,
    async getGroup() { const s = await getDoc(groupRef); return s.exists() ? s.data() : null; },
    saveGroup(data) { return setDoc(groupRef, data); },
    onGroup(cb, onErr) { return onSnapshot(groupRef, (s) => cb(s.exists() ? s.data() : null), onErr); },
    onRiders(cb, onErr) {
      return onSnapshot(ridersRef, (snap) => {
        const out = {};
        snap.forEach((d) => { out[d.id] = d.data(); });
        cb(out);
      }, onErr);
    },
    async getRiders() { const snap = await getDocs(ridersRef); const out = {}; snap.forEach((d) => { out[d.id] = d.data(); }); return out; },
    saveRider(id, data, opts = {}) {
      const { uid: _u, uids: cur, ...rest } = data;
      const owners = ownersFor(cur, uid, opts);
      return setDoc(doc(ridersRef, id), owners.length ? { ...rest, uids: owners } : rest);
    },
    // La preuve est déposée dans un document illisible par les appareils ; les règles vérifient
    // qu'elle correspond à l'empreinte adminHash du groupe avant d'accepter l'ajout aux administrateurs.
    claimRider(id, proof) { return setDoc(doc(ridersRef, id, "claims", uid), { proof }); },
    async claimAdmin(proof) {
      await setDoc(doc(fs, "groups", code, "claims", uid), { proof });
      await updateDoc(groupRef, { admins: arrayUnion(uid) });
    },
  };
}

function localStore(code) {
  const key = `velotaf:demo:${code}`;
  let uid = null;
  try { uid = localStorage.getItem("velotaf:demo-uid"); } catch {}
  if (!uid) { uid = "demo" + Math.random().toString(36).slice(2, 12); try { localStorage.setItem("velotaf:demo-uid", uid); } catch {} }

  const read = () => { try { return JSON.parse(localStorage.getItem(key)) || { group: null, riders: {} }; } catch { return { group: null, riders: {} }; } };
  const write = (v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} emit(); };
  const groupCbs = new Set(), riderCbs = new Set();
  const emit = () => { const v = read(); groupCbs.forEach((cb) => cb(v.group)); riderCbs.forEach((cb) => cb({ ...v.riders })); };
  window.addEventListener("storage", (e) => { if (e.key === key) emit(); });

  return {
    kind: "local",
    uid,
    async getGroup() { return read().group; },
    async saveGroup(data) {
      // Même contrôle que les règles Firestore, pour que le mode démo se comporte pareil.
      const v = read(), admins = v.group && v.group.admins;
      if (v.group && admins && !admins.includes(uid)) throw new Error("seuls les administrateurs peuvent modifier les réglages");
      v.group = data; write(v);
    },
    onGroup(cb) { groupCbs.add(cb); queueMicrotask(() => cb(read().group)); return () => groupCbs.delete(cb); },
    onRiders(cb) { riderCbs.add(cb); queueMicrotask(() => cb({ ...read().riders })); return () => riderCbs.delete(cb); },
    async getRiders() { return { ...read().riders }; },
    async claimRider(id, proof) {
      const v = read(), r = v.riders[id];
      if (!r || !r.ownerHash || (await sha256hex(proof)) !== r.ownerHash) throw Object.assign(new Error("lien personnel refusé"), { code: "permission-denied" });
      v.claims = { ...(v.claims || {}), [`${id}:${uid}`]: r.ownerHash }; write(v);
    },
    async claimAdmin(proof) {
      const v = read();
      if (!v.group || !v.group.adminHash || (await sha256hex(proof)) !== v.group.adminHash)
        throw Object.assign(new Error("code administrateur refusé"), { code: "permission-denied" });
      if (!v.group.admins.includes(uid)) v.group.admins = [...v.group.admins, uid];
      write(v);
    },
    async saveRider(id, data, opts = {}) {
      const { uid: _u, uids: cur, ...rest } = data;
      const owners = ownersFor(cur, uid, opts);
      const v = read(), old = v.riders[id], was = old ? ownersOf(old) : [];
      // Mêmes contrôles que les règles Firestore
      const admin = !!(v.group && Array.isArray(v.group.admins) && v.group.admins.includes(uid));
      const proven = !!(old && old.ownerHash && (v.claims || {})[`${id}:${uid}`] === old.ownerHash);
      const subset = owners.includes(uid) && owners.every((u) => u === uid || was.includes(u));
      const ok = admin || (!old ? owners.length === 1 && owners[0] === uid
        : !was.length ? owners.length === 1 && owners[0] === uid
        : (was.includes(uid) || proven) && subset);
      if (!ok) throw Object.assign(new Error("fiche verrouillée par un autre appareil"), { code: "permission-denied" });
      v.riders[id] = owners.length ? { ...rest, uids: owners } : rest; write(v);
    },
  };
}
