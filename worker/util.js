// util.js - helper kecil yang dipakai semua modul backend

export const enc = new TextEncoder();
export const dec = new TextDecoder();

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
export function fail(status, message, extra) {
  throw new HttpError(status, message, extra);
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function cors(env, request) {
  const allowed = String(env.ALLOWED_ORIGIN || "*").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = request.headers.get("origin") || "";
  const allow = allowed.includes("*") ? "*" : allowed.includes(origin) ? origin : allowed[0] || "*";
  return {
    "access-control-allow-origin": allow,
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

// ---------- config & limits
const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
export function limits(env) {
  return {
    maxCodeBytes: num(env.MAX_CODE_BYTES, 100 * 1024),
    maxDeploys: num(env.MAX_DEPLOYS, 10),
    maxTokens: num(env.MAX_TOKENS, 10),
    sessionDays: num(env.SESSION_DAYS, 7),
  };
}
export const isAdmin = (env, username) =>
  String(env.ADMIN_USERS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean).includes(username);

// ---------- random + hash
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"; // a-z + 0-9
export function randomId(len = 32) {
  // rejection sampling: 252 = 36 * 7, jadi distribusinya rata (nggak bias)
  let out = "";
  while (out.length < len) {
    const buf = crypto.getRandomValues(new Uint8Array(len * 2));
    for (const b of buf) {
      if (b < 252 && out.length < len) out += ALPHABET[b % 36];
    }
  }
  return out;
}
export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (hex) => Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16));
export const randomHex = (n = 16) => toHex(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256Hex(text) {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- validasi
export const USER_RE = /^[a-z0-9_]{3,20}$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{1,26}[a-z0-9]$/; // 3-28 karakter
const RESERVED_NAMES = new Set([
  "main", "master", "template", "www", "api", "admin", "app", "dev", "staging", "test", "root", "boyw",
  "dashboard", "login", "static", "assets", "cdn", "mail", "docs", "status", "support", "help", "preview",
]);
export const RESERVED_USERS = new Set(["admin", "root", "boyw", "system", "support", "null", "undefined"]);

// balikin pesan error (string) kalau nama jelek, atau null kalau oke
export function nameProblem(name) {
  if (!NAME_RE.test(name)) return "Nama 3-28 karakter: huruf kecil, angka, dan strip (nggak boleh diawali/diakhiri strip).";
  if (name.includes("--") || name.startsWith("xn")) return "Nama nggak boleh mengandung '--' atau diawali 'xn'.";
  if (RESERVED_NAMES.has(name)) return "Nama itu udah dipakai sistem.";
  return null;
}

// ---------- KV helpers (binding: BOYW)
export const kget = (env, key) => env.BOYW.get(key, "json");
export const kput = (env, key, val, opts) => env.BOYW.put(key, JSON.stringify(val), opts);
export const kdel = (env, key) => env.BOYW.delete(key);
export async function klist(env, prefix, max = 300) {
  const out = [];
  let cursor;
  do {
    const r = await env.BOYW.list({ prefix, cursor, limit: 1000 });
    out.push(...r.keys);
    cursor = r.list_complete ? undefined : r.cursor;
  } while (cursor && out.length < max);
  return out.slice(0, max);
}

export async function readJson(request, maxChars = 160 * 1024) {
  const text = await request.text();
  if (text.length > maxChars) fail(413, "Request kegedean.");
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : {};
  } catch {
    return fail(400, "Body harus JSON yang valid.");
  }
}

// rate limit berbasis KV (window tetap, kira-kira aja karena KV eventually consistent)
export async function rateLimit(env, key, max, windowSec) {
  const k = `rl:${key}`;
  const now = Date.now();
  const raw = await kget(env, k);
  const rec = raw && raw.reset > now ? raw : { count: 0, reset: now + windowSec * 1000 };
  if (rec.count >= max) {
    const retryAfter = Math.ceil((rec.reset - now) / 1000);
    fail(429, `Kebanyakan percobaan, coba lagi sekitar ${Math.ceil(retryAfter / 60)} menit.`, { retryAfter });
  }
  rec.count++;
  await kput(env, k, rec, { expirationTtl: Math.max(60, Math.ceil((rec.reset - now) / 1000)) });
}

// catatan aktivitas per user (maks 40, terbaru di atas)
export async function logActivity(env, username, type, text) {
  const arr = (await kget(env, `act:${username}`)) || [];
  arr.unshift({ t: new Date().toISOString(), type, text });
  await kput(env, `act:${username}`, arr.slice(0, 40));
}

// jalanin promise di background kalau ada ctx, kalau nggak ya ditunggu
export function defer(ctx, promise) {
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(promise);
  else return promise;
}
