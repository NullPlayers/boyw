// auth.js - akun, sesi login, dan API token (format: BOYW-SK_ + id acak a-z0-9)

import {
  USER_RE, RESERVED_USERS, fail, json, limits, isAdmin, randomId, randomHex, fromHex, toHex,
  sha256Hex, safeEqual, kget, kput, kdel, klist, readJson, rateLimit, logActivity, defer, enc,
} from "./util.js";

export const TOKEN_PREFIX = "BOYW-SK_";
const SESSION_PREFIX = "BOYW-SS_";
export const SCOPES = ["read", "deploy", "delete"];
const EXPIRY = { never: 0, "30": 30, "90": 90 };

// ---------- password (PBKDF2-SHA256, batas Workers = 100000 iterasi)
const iterOf = (env) => Math.min(100000, parseInt(env.PBKDF2_ITER, 10) || 100000);

async function pbkdf2(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(saltHex), iterations },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

function checkPassword(pw) {
  if (pw.length < 8) fail(400, "Password minimal 8 karakter.");
  if (pw.length > 128) fail(400, "Password maksimal 128 karakter.");
}

async function hashFor(env, password) {
  const salt = randomHex(16);
  const iter = iterOf(env);
  return { salt, iter, hash: await pbkdf2(password, salt, iter) };
}

async function verifyPassword(user, password) {
  return safeEqual(await pbkdf2(password, user.salt, user.iter), user.hash);
}

export const publicUser = (env, u) => ({
  username: u.username,
  createdAt: u.createdAt,
  admin: isAdmin(env, u.username),
});

// ---------- sesi
async function issueSession(env, user) {
  const secret = SESSION_PREFIX + randomId(40);
  const ttl = limits(env).sessionDays * 86400;
  await kput(env, `sess:${await sha256Hex(secret)}`, { u: user.username, ver: user.ver }, { expirationTtl: ttl });
  return { session: secret, user: publicUser(env, user) };
}

export async function register(env, request, ip) {
  if (String(env.REGISTRATION || "open") === "closed") fail(403, "Pendaftaran lagi ditutup.");
  const b = await readJson(request);
  await rateLimit(env, `reg:${ip}`, 5, 3600);
  const username = String(b.username || "").trim().toLowerCase();
  const password = String(b.password || "");
  if (!USER_RE.test(username)) fail(400, "Username 3-20 karakter: huruf kecil, angka, underscore.");
  if (RESERVED_USERS.has(username)) fail(400, "Username itu nggak bisa dipakai.");
  checkPassword(password);
  if (b.agree !== true) fail(400, "Setujuin aturan pemakaian dulu.");
  if (await env.BOYW.get(`user:${username}`)) fail(409, "Username udah dipakai.");
  const user = { username, ...(await hashFor(env, password)), createdAt: new Date().toISOString(), ver: 1 };
  await kput(env, `user:${username}`, user);
  await logActivity(env, username, "account.create", "Akun dibuat");
  return json(await issueSession(env, user), 201);
}

export async function login(env, request, ip) {
  const b = await readJson(request);
  const username = String(b.username || "").trim().toLowerCase();
  await rateLimit(env, `login:${ip}`, 20, 900);
  await rateLimit(env, `loginu:${username.slice(0, 20)}`, 8, 900);
  const user = USER_RE.test(username) ? await kget(env, `user:${username}`) : null;
  // tetap hitung hash biar waktunya mirip (nggak bocorin username ada/nggak)
  const ok = user
    ? await verifyPassword(user, String(b.password || ""))
    : (await pbkdf2("x", "00".repeat(16), iterOf(env)), false);
  if (!ok) fail(401, "Username atau password salah.");
  return json(await issueSession(env, user));
}

export async function logout(env, auth) {
  if (auth.sessionHash) await kdel(env, `sess:${auth.sessionHash}`);
  return json({ ok: true });
}

// ---------- baca Authorization header -> { user, via, scopes }
export async function authenticate(env, request, ctx) {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "");
  if (!m) fail(401, "Belum login.");
  const raw = m[1];
  const hash = await sha256Hex(raw);

  if (raw.startsWith(TOKEN_PREFIX)) {
    const rec = await kget(env, `tok:${hash}`);
    if (!rec) fail(401, "API token nggak valid.");
    if (rec.exp && Date.parse(rec.exp) < Date.now()) fail(401, "API token udah kadaluarsa.");
    const user = await kget(env, `user:${rec.u}`);
    if (!user) fail(401, "Pemilik token nggak ditemukan.");
    const secsLeft = rec.exp ? (Date.parse(rec.exp) - Date.now()) / 1000 : Infinity;
    if (secsLeft > 120 && (!rec.lastUsed || Date.now() - Date.parse(rec.lastUsed) > 10 * 60 * 1000)) {
      rec.lastUsed = new Date().toISOString();
      await defer(ctx, kput(env, `tok:${hash}`, rec, rec.exp ? { expiration: Math.ceil(Date.parse(rec.exp) / 1000) } : undefined));
    }
    return { user, via: "token", scopes: rec.scopes };
  }

  const rec = raw.startsWith(SESSION_PREFIX) ? await kget(env, `sess:${hash}`) : null;
  if (!rec) fail(401, "Sesi habis, login lagi ya.");
  const user = await kget(env, `user:${rec.u}`);
  if (!user || user.ver !== rec.ver) fail(401, "Sesi nggak valid, login lagi ya.");
  return { user, via: "session", scopes: SCOPES, sessionHash: hash };
}

export function needSession(auth) {
  if (auth.via !== "session") fail(403, "Aksi ini cuma bisa dari website (login), nggak bisa pakai API token.");
}
export function needScope(auth, scope) {
  if (!auth.scopes.includes(scope)) fail(403, `API token ini nggak punya izin '${scope}'.`);
}

// ---------- API token
const viewToken = (r) => ({
  id: r.id,
  name: r.name,
  scopes: r.scopes,
  preview: `${TOKEN_PREFIX}********${r.last4}`,
  createdAt: r.createdAt,
  exp: r.exp,
  lastUsed: r.lastUsed,
});

async function tokenRecords(env, username) {
  const out = [];
  for (const k of await klist(env, `utok:${username}:`)) {
    const hash = await env.BOYW.get(k.name);
    const rec = hash ? await kget(env, `tok:${hash}`) : null;
    if (rec) out.push(rec);
    else await kdel(env, k.name); // token udah kadaluarsa / hilang
  }
  return out;
}

export async function countTokens(env, username) {
  return (await tokenRecords(env, username)).length;
}

export async function listTokens(env, auth) {
  needSession(auth);
  const recs = await tokenRecords(env, auth.user.username);
  recs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return json({ tokens: recs.map(viewToken), limit: limits(env).maxTokens });
}

export async function createToken(env, auth, body) {
  needSession(auth);
  const u = auth.user.username;
  const max = limits(env).maxTokens;
  if ((await tokenRecords(env, u)).length >= max) fail(403, `Maksimal ${max} token. Hapus yang lama dulu.`);
  const name = String(body.name || "").trim().slice(0, 40) || "Token tanpa nama";
  const scopes = SCOPES.filter((s) => Array.isArray(body.scopes) && body.scopes.includes(s));
  if (!scopes.length) fail(400, "Pilih minimal satu izin.");
  const days = EXPIRY[String(body.expires || "never")];
  if (days === undefined) fail(400, "Pilihan kadaluarsa nggak valid.");

  const id = randomId(32); // a-z 0-9
  const secret = TOKEN_PREFIX + id;
  const hash = await sha256Hex(secret);
  const now = new Date();
  const rec = {
    id: randomId(8),
    u,
    name,
    scopes,
    last4: id.slice(-4),
    createdAt: now.toISOString(),
    exp: days ? new Date(now.getTime() + days * 86400000).toISOString() : null,
    lastUsed: null,
  };
  const opts = days ? { expirationTtl: days * 86400 } : undefined;
  await kput(env, `tok:${hash}`, rec, opts);
  await env.BOYW.put(`utok:${u}:${rec.id}`, hash, opts);
  await logActivity(env, u, "token.create", `Token "${name}" dibuat`);
  // token asli cuma dikirim SEKALI ini, di server yang disimpan cuma hash-nya
  return json({ token: secret, meta: viewToken(rec) }, 201);
}

export async function revokeToken(env, auth, id) {
  needSession(auth);
  const u = auth.user.username;
  const idxKey = `utok:${u}:${id}`;
  const hash = await env.BOYW.get(idxKey);
  if (!hash) fail(404, "Token nggak ketemu.");
  const rec = await kget(env, `tok:${hash}`);
  await kdel(env, `tok:${hash}`);
  await kdel(env, idxKey);
  await logActivity(env, u, "token.revoke", `Token "${rec ? rec.name : id}" dicabut`);
  return json({ ok: true });
}

// ---------- akun
export async function confirmPassword(env, auth, password) {
  needSession(auth);
  await rateLimit(env, `pw:${auth.user.username}`, 10, 900);
  if (!(await verifyPassword(auth.user, String(password || "")))) fail(403, "Password salah.");
}

export async function changePassword(env, auth, body) {
  await confirmPassword(env, auth, body.current);
  const next = String(body.next || "");
  checkPassword(next);
  const user = { ...auth.user, ...(await hashFor(env, next)), ver: auth.user.ver + 1 };
  await kput(env, `user:${user.username}`, user);
  await logActivity(env, user.username, "account.password", "Password diganti");
  return json(await issueSession(env, user)); // semua sesi lama otomatis mati
}

export async function signoutAll(env, auth) {
  needSession(auth);
  const user = { ...auth.user, ver: auth.user.ver + 1 };
  await kput(env, `user:${user.username}`, user);
  await logActivity(env, user.username, "account.signout", "Keluar dari semua perangkat");
  return json(await issueSession(env, user));
}

export async function removeUser(env, username) {
  for (const k of await klist(env, `utok:${username}:`)) {
    const hash = await env.BOYW.get(k.name);
    if (hash) await kdel(env, `tok:${hash}`);
    await kdel(env, k.name);
  }
  await kdel(env, `act:${username}`);
  await kdel(env, `user:${username}`);
}
