// Tes smoke backend: pakai KV palsu + GitHub palsu (semua di memori).
// Jalanin: node tests/worker.test.mjs
import worker from "../worker/index.js";

// ---------- KV palsu
class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) {
    const e = this.m.get(k);
    if (!e || (e.exp && e.exp < Date.now())) return null;
    return type === "json" ? JSON.parse(e.v) : e.v;
  }
  async put(k, v, o = {}) {
    const exp = o.expirationTtl ? Date.now() + o.expirationTtl * 1000 : o.expiration ? o.expiration * 1000 : 0;
    this.m.set(k, { v, exp });
  }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = "" } = {}) {
    const keys = [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
    return { keys, list_complete: true };
  }
}

// ---------- GitHub palsu
const gh = { refs: { template: "sha-template" }, files: {}, commits: {}, n: 0 };
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method || "GET").toUpperCase();
  if (url.hostname !== "api.github.com") {
    // probe URL deploy: anggap sudah live
    return new Response("<html>hello</html>", { status: 200 });
  }
  const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
  let m;
  if ((m = path.match(/^\/git\/ref\/heads\/(.+)$/)) && method === "GET") {
    const sha = gh.refs[decodeURIComponent(m[1])];
    return sha ? reply(200, { object: { sha } }) : reply(404, { message: "Not Found" });
  }
  if (path === "/git/refs" && method === "POST") {
    const b = JSON.parse(init.body);
    const name = b.ref.replace("refs/heads/", "");
    if (gh.refs[name]) return reply(422, { message: "Reference already exists" });
    gh.refs[name] = b.sha;
    gh.files[name] = {};
    gh.commits[name] = [];
    return reply(201, { ref: b.ref });
  }
  if ((m = path.match(/^\/git\/refs\/heads\/(.+)$/)) && method === "DELETE") {
    const name = decodeURIComponent(m[1]);
    delete gh.refs[name]; delete gh.files[name]; delete gh.commits[name];
    return reply(204);
  }
  if ((m = path.match(/^\/contents\/(.+)$/))) {
    const file = decodeURIComponent(m[1]);
    if (method === "GET") {
      const ref = url.searchParams.get("ref");
      let hit = gh.files[ref] && gh.files[ref][file];
      if (!hit) { // ref bisa berupa sha commit
        for (const br of Object.keys(gh.commits)) {
          const c = gh.commits[br].find((x) => x.sha === ref);
          if (c) hit = { text: c.text, sha: "blob-" + c.sha };
        }
      }
      return hit ? reply(200, { sha: hit.sha, content: b64(hit.text) }) : reply(404, { message: "Not Found" });
    }
    if (method === "PUT") {
      const b = JSON.parse(init.body);
      const cur = gh.files[b.branch][file];
      if (cur && cur.sha !== b.sha) return reply(409, { message: "sha mismatch" });
      const sha = "c" + (++gh.n).toString(16).padStart(7, "0");
      const text = Buffer.from(b.content, "base64").toString("utf8");
      gh.files[b.branch][file] = { text, sha: "blob-" + sha };
      gh.commits[b.branch].unshift({ sha, message: b.message, text, date: new Date().toISOString() });
      return reply(200, { commit: { sha } });
    }
  }
  if (path === "/commits" && method === "GET") {
    const list = gh.commits[url.searchParams.get("sha")] || [];
    return reply(200, list.map((c) => ({ sha: c.sha, commit: { message: c.message, author: { date: c.date } } })));
  }
  return reply(500, { message: "stub: " + method + " " + path });
};

// ---------- helper tes
const env = {
  BOYW: new FakeKV(), GITHUB_TOKEN: "t", GITHUB_OWNER: "me", GITHUB_REPO: "boyw", TEMPLATE_BRANCH: "template",
  PAGES_DOMAIN: "boyw.pages.dev", ALLOWED_ORIGIN: "https://boyw.pages.dev", MAX_DEPLOYS: "3", ADMIN_USERS: "lana", PBKDF2_ITER: "1000",
};
const ctx = { waitUntil: (p) => p };
async function call(method, path, { body, token, ip = "1.1.1.1" } = {}) {
  const headers = { "content-type": "application/json", "cf-connecting-ip": ip, origin: "https://boyw.pages.dev" };
  if (token) headers.authorization = "Bearer " + token;
  const res = await worker.fetch(new Request("https://api.test" + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, ctx);
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, res };
}
let pass = 0, failed = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log("  ok   " + label); }
  else { failed++; console.log("  FAIL " + label, extra !== undefined ? JSON.stringify(extra) : ""); }
}

// ---------- skenario
const WORKER_CODE = "export default { async fetch() { return new Response('hi'); } }";

console.log("publik");
let r = await call("GET", "/api/project");
ok(r.status === 200 && r.data.name === "BYOYW" && r.data.domain === "boyw.pages.dev", "GET /api/project", r.data);
ok(r.res.headers.get("access-control-allow-origin") === "https://boyw.pages.dev", "header CORS ada");
r = await call("GET", "/api/me");
ok(r.status === 401, "tanpa login -> 401");

console.log("akun");
r = await call("POST", "/api/register", { body: { username: "Lana", password: "short", agree: true } });
ok(r.status === 400, "password pendek ditolak", r.data);
r = await call("POST", "/api/register", { body: { username: "lana", password: "rahasia-banget", agree: false } });
ok(r.status === 400, "tanpa setuju aturan ditolak", r.data);
r = await call("POST", "/api/register", { body: { username: "Lana", password: "rahasia-banget", agree: true } });
ok(r.status === 201 && r.data.session.startsWith("BOYW-SS_") && r.data.user.username === "lana" && r.data.user.admin === true, "register lana (admin)", r.data);
const sess = r.data.session;
r = await call("POST", "/api/register", { body: { username: "lana", password: "rahasia-banget", agree: true } });
ok(r.status === 409, "username kembar -> 409");
r = await call("GET", "/api/me", { token: sess });
ok(r.status === 200 && r.data.user.username === "lana" && r.data.via === "session", "GET /api/me pakai sesi", r.data);
r = await call("POST", "/api/login", { body: { username: "lana", password: "salah-salah" } });
ok(r.status === 401, "login password salah -> 401");
r = await call("POST", "/api/login", { body: { username: "lana", password: "rahasia-banget" } });
ok(r.status === 200 && r.data.session, "login benar");

console.log("api token");
r = await call("POST", "/api/tokens", { token: sess, body: { name: "ci", scopes: [] } });
ok(r.status === 400, "token tanpa izin ditolak");
r = await call("POST", "/api/tokens", { token: sess, body: { name: "ci", scopes: ["read", "deploy"], expires: "30" } });
const apiTok = r.data && r.data.token;
ok(r.status === 201 && /^BOYW-SK_[a-z0-9]{32}$/.test(apiTok), "format token BOYW-SK_ + 32 a-z0-9", apiTok);
ok(r.data.meta.preview === "BOYW-SK_********" + apiTok.slice(-4) && r.data.meta.exp, "preview ke-mask + ada kadaluarsa");
r = await call("GET", "/api/tokens", { token: sess });
ok(r.status === 200 && r.data.tokens.length === 1 && !JSON.stringify(r.data).includes(apiTok), "list token nggak bocorin secret");
const tokId = r.data.tokens[0].id;
r = await call("GET", "/api/tokens", { token: apiTok });
ok(r.status === 403, "API token nggak boleh ngatur token");

console.log("deploy");
r = await call("POST", "/api/deploys", { token: apiTok, body: { name: "api", type: "worker", code: WORKER_CODE } });
ok(r.status === 400, "nama reserved ditolak", r.data);
r = await call("POST", "/api/deploys", { token: apiTok, body: { name: "Bad_Name", type: "worker", code: WORKER_CODE } });
ok(r.status === 400, "nama jelek ditolak");
r = await call("POST", "/api/deploys", { token: apiTok, body: { name: "mcp", type: "worker", code: "console.log(1)" } });
ok(r.status === 400, "worker tanpa export default ditolak", r.data);
r = await call("POST", "/api/deploys", { token: apiTok, body: { name: "mcp", type: "worker", code: WORKER_CODE, description: "server mcp" } });
ok(r.status === 201 && r.data.deploy.url === "https://mcp.boyw.pages.dev" && r.data.deploy.version === 1, "deploy mcp via API token", r.data);
ok(gh.files.mcp && gh.files.mcp["public/_worker.js"].text === WORKER_CODE, "file masuk branch mcp");
r = await call("POST", "/api/deploys", { token: apiTok, body: { name: "mcp", type: "worker", code: WORKER_CODE } });
ok(r.status === 409, "nama kembar -> 409");
r = await call("GET", "/api/check-name?name=mcp", { token: sess });
ok(r.status === 200 && r.data.available === false, "check-name: mcp udah dipakai");
r = await call("GET", "/api/check-name?name=halo-dunia", { token: sess });
ok(r.data.available === true, "check-name: halo-dunia kosong");
r = await call("POST", "/api/deploys", { token: sess, body: { name: "site", type: "static", code: "<h1>hai &amp; selamat datang ✓</h1>" } });
ok(r.status === 201 && gh.files.site["public/index.html"], "deploy static", r.data);
r = await call("GET", "/api/deploys/site", { token: sess });
ok(r.data.code === "<h1>hai &amp; selamat datang ✓</h1>", "baca balik code (utf-8 aman)", r.data);
r = await call("PUT", "/api/deploys/mcp", { token: apiTok, body: { code: WORKER_CODE + "\n// v2" } });
ok(r.status === 200 && r.data.deploy.version === 2, "update jadi v2", r.data);
r = await call("PUT", "/api/deploys/mcp", { token: apiTok, body: { code: WORKER_CODE + "\n// v2" } });
ok(r.data.unchanged === true, "update tanpa perubahan -> unchanged");
r = await call("GET", "/api/deploys/mcp/history", { token: sess });
ok(r.status === 200 && r.data.history.length === 2, "riwayat 2 commit", r.data);
const firstSha = r.data.history[1].sha;
r = await call("POST", "/api/deploys/mcp/restore", { token: sess, body: { sha: firstSha } });
ok(r.status === 200 && r.data.deploy.version === 3 && gh.files.mcp["public/_worker.js"].text === WORKER_CODE, "restore ke versi pertama -> v3", r.data);
r = await call("GET", "/api/deploys/mcp/status", { token: sess });
ok(r.status === 200 && ["building", "live"].includes(r.data.status), "status", r.data);
r = await call("GET", "/api/deploys", { token: sess });
ok(r.data.deploys.length === 2, "list 2 deploy");
r = await call("GET", "/api/stats", { token: sess });
ok(r.data.deploys === 2 && r.data.tokens === 1 && r.data.limits.maxDeploys === 3, "stats", r.data);
r = await call("POST", "/api/deploys", { token: sess, body: { name: "ketiga", type: "static", code: "<p>x</p>" } });
ok(r.status === 201, "deploy ke-3 masih boleh");
r = await call("POST", "/api/deploys", { token: sess, body: { name: "keempat", type: "static", code: "<p>x</p>" } });
ok(r.status === 403, "kuota 3 habis -> 403", r.data);
r = await call("DELETE", "/api/deploys/ketiga", { token: apiTok });
ok(r.status === 403, "token tanpa izin delete -> 403");
r = await call("DELETE", "/api/deploys/ketiga", { token: sess });
ok(r.status === 200 && !gh.refs.ketiga, "hapus deploy (branch ikut kehapus)");

console.log("user lain");
r = await call("POST", "/api/register", { body: { username: "budi", password: "passwordnya-budi", agree: true }, ip: "2.2.2.2" });
const budi = r.data.session;
r = await call("GET", "/api/deploys/mcp", { token: budi });
ok(r.status === 404, "budi nggak bisa lihat deploy lana");
r = await call("DELETE", "/api/deploys/mcp", { token: budi });
ok(r.status === 404, "budi nggak bisa hapus deploy lana");
r = await call("GET", "/api/deploys?all=1", { token: budi });
ok(r.data.deploys.length === 0 && r.data.all === false, "budi bukan admin: ?all=1 diabaikan");
r = await call("GET", "/api/deploys?all=1", { token: sess });
ok(r.data.all === true && r.data.deploys.length === 2, "lana (admin) bisa lihat semua");

console.log("keamanan akun");
r = await call("DELETE", "/api/tokens/" + tokId, { token: sess });
ok(r.status === 200, "cabut token");
r = await call("GET", "/api/deploys", { token: apiTok });
ok(r.status === 401, "token yang dicabut -> 401");
r = await call("POST", "/api/account/password", { token: sess, body: { current: "bukan-ini", next: "password-baru-123" } });
ok(r.status === 403, "ganti password: password lama salah");
r = await call("POST", "/api/account/password", { token: sess, body: { current: "rahasia-banget", next: "password-baru-123" } });
const sess2 = r.data && r.data.session;
ok(r.status === 200 && sess2, "ganti password");
r = await call("GET", "/api/me", { token: sess });
ok(r.status === 401, "sesi lama mati setelah ganti password");
r = await call("GET", "/api/me", { token: sess2 });
ok(r.status === 200, "sesi baru jalan");
r = await call("POST", "/api/account/signout-all", { token: sess2 });
ok(r.status === 200, "signout-all");
r = await call("GET", "/api/me", { token: sess2 });
ok(r.status === 401, "sesi sebelum signout-all mati");
r = await call("POST", "/api/login", { body: { username: "lana", password: "password-baru-123" } });
const sess3 = r.data.session;
ok(r.status === 200, "login pakai password baru");
for (let i = 0; i < 9; i++) await call("POST", "/api/login", { body: { username: "lana", password: "ngawur-" + i }, ip: "9.9.9.9" });
r = await call("POST", "/api/login", { body: { username: "lana", password: "password-baru-123" }, ip: "8.8.8.8" });
ok(r.status === 429, "brute force dibatasi (rate limit per username)");

console.log("hapus akun");
r = await call("DELETE", "/api/account", { token: sess3, body: { password: "salah" } });
ok(r.status === 403, "hapus akun: password salah");
// (rate limit login di atas nggak ngaruh ke endpoint ini)
r = await call("DELETE", "/api/account", { token: sess3, body: { password: "password-baru-123" } });
ok(r.status === 200 && !gh.refs.mcp && !gh.refs.site, "akun terhapus + semua branch deploy ikut hilang", r.data);
r = await call("GET", "/api/me", { token: sess3 });
ok(r.status === 401, "setelah akun dihapus -> 401");

console.log(`\n${pass} lolos, ${failed} gagal`);
process.exit(failed ? 1 : 0);
