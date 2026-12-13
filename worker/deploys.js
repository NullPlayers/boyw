// deploys.js - bikin, edit, hapus, riwayat, dan status deploy
// Tiap deploy = 1 branch di repo GitHub. Cloudflare Pages otomatis build branch itu
// jadi https://<nama>.<PAGES_DOMAIN>

import { fail, json, limits, isAdmin, enc, kget, kput, kdel, klist, rateLimit, logActivity, nameProblem } from "./util.js";
import { needScope, countTokens } from "./auth.js";
import { ghClient } from "./github.js";
import { cfEnabled, cfStatus, cfPurge } from "./cf.js";

const pathFor = (type) => (type === "worker" ? "public/_worker.js" : "public/index.html");
const urlFor = (env, name) => `https://${name}.${env.PAGES_DOMAIN || "boyw.pages.dev"}`;
const byteLen = (s) => enc.encode(s).length;
const nameOfKey = (key) => key.split(":").pop();

function validateCode(env, type, code) {
  const max = limits(env).maxCodeBytes;
  if (!code.trim()) fail(400, "Script-nya kosong.");
  if (byteLen(code) > max) fail(413, `Script kegedean (maks ${Math.round(max / 1024)} KB).`);
  if (code.includes("\u0000")) fail(400, "Script mengandung karakter aneh (null byte).");
  if (type === "worker" && !/export\s+default/.test(code)) {
    fail(400, "Worker harus pakai module syntax: export default { async fetch(request, env) { ... } }");
  }
}

async function loadOwned(env, auth, name) {
  const rec = await kget(env, `dep:${String(name).toLowerCase()}`);
  if (!rec || (rec.owner !== auth.user.username && !isAdmin(env, auth.user.username))) fail(404, "Deploy nggak ketemu.");
  return rec;
}

async function ownedRecords(env, username) {
  const keys = await klist(env, `owned:${username}:`);
  const recs = await Promise.all(keys.map((k) => kget(env, `dep:${nameOfKey(k.name)}`)));
  return recs.filter(Boolean);
}

// ---------- baca
export async function checkName(env, auth, url) {
  needScope(auth, "read");
  const name = String(url.searchParams.get("name") || "").trim().toLowerCase();
  const problem = nameProblem(name);
  if (problem) return json({ name, available: false, reason: problem });
  const taken = await kget(env, `dep:${name}`);
  return json({ name, available: !taken, reason: taken ? "Nama itu udah dipakai." : null, url: urlFor(env, name) });
}

export async function listDeploys(env, auth, url) {
  needScope(auth, "read");
  const all = url.searchParams.get("all") === "1" && isAdmin(env, auth.user.username);
  let recs;
  if (all) {
    const keys = await klist(env, "dep:", 300);
    recs = (await Promise.all(keys.map((k) => kget(env, k.name)))).filter(Boolean);
  } else {
    recs = await ownedRecords(env, auth.user.username);
  }
  recs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return json({ deploys: recs, all, limit: limits(env).maxDeploys });
}

export async function getDeploy(env, auth, name) {
  needScope(auth, "read");
  const rec = await loadOwned(env, auth, name);
  const file = await ghClient(env).getFile(pathFor(rec.type), rec.name);
  return json({ deploy: rec, code: file ? file.text : "" });
}

export async function stats(env, auth) {
  needScope(auth, "read");
  const u = auth.user.username;
  const recs = await ownedRecords(env, u);
  const count = (s) => recs.filter((r) => r.status === s).length;
  const lim = limits(env);
  return json({
    deploys: recs.length,
    live: count("live"),
    building: count("building"),
    failed: count("failed"),
    bytes: recs.reduce((n, r) => n + (r.bytes || 0), 0),
    tokens: await countTokens(env, u),
    limits: { maxDeploys: lim.maxDeploys, maxTokens: lim.maxTokens, maxCodeBytes: lim.maxCodeBytes },
  });
}

// ---------- tulis
export async function createDeploy(env, auth, body) {
  needScope(auth, "deploy");
  const u = auth.user.username;
  await rateLimit(env, `dep:${u}`, 30, 3600);

  const name = String(body.name || "").trim().toLowerCase();
  const type = body.type === "static" ? "static" : "worker";
  const code = typeof body.code === "string" ? body.code : "";
  const description = String(body.description || "").trim().slice(0, 120);

  const problem = nameProblem(name);
  if (problem) fail(400, problem);
  validateCode(env, type, code);

  const maxDeploys = limits(env).maxDeploys;
  if ((await klist(env, `owned:${u}:`)).length >= maxDeploys) {
    fail(403, `Kuota deploy habis (maks ${maxDeploys}). Hapus yang lama dulu.`);
  }
  if (await kget(env, `dep:${name}`)) fail(409, "Nama itu udah dipakai orang lain.");

  const gh = ghClient(env);
  const baseSha = await gh.refSha(env.TEMPLATE_BRANCH || "template");
  if (!baseSha) fail(500, "Branch template nggak ketemu di repo.");
  if ((await gh.createBranch(name, baseSha)) === "exists") fail(409, "Branch dengan nama itu udah ada di repo.");

  const path = pathFor(type);
  let commit;
  try {
    const existing = await gh.getFile(path, name); // kalau template udah punya file ini, butuh sha-nya
    commit = await gh.putFile(path, code, name, `deploy ${name} v1 by ${u}`, existing && existing.sha);
  } catch (e) {
    await gh.deleteBranch(name).catch(() => {}); // bersihin biar nama nggak nyangkut
    throw e;
  }

  const now = new Date().toISOString();
  const rec = {
    name, owner: u, type, description, url: urlFor(env, name),
    createdAt: now, updatedAt: now, version: 1, bytes: byteLen(code), status: "building", lastCommit: commit,
  };
  await kput(env, `dep:${name}`, rec);
  await kput(env, `owned:${u}:${name}`, 1);
  await logActivity(env, u, "deploy.create", `Deploy ${name} dibuat`);
  return json({ deploy: rec }, 201);
}

async function commitVersion(env, auth, rec, code, verb) {
  const gh = ghClient(env);
  const path = pathFor(rec.type);
  const file = await gh.getFile(path, rec.name);
  if (file && file.text === code) {
    await kput(env, `dep:${rec.name}`, rec); // siapa tau deskripsinya berubah
    return json({ deploy: rec, unchanged: true });
  }
  const version = rec.version + 1;
  const commit = await gh.putFile(path, code, rec.name, `${verb} v${version} by ${auth.user.username}`, file && file.sha);
  Object.assign(rec, { version, bytes: byteLen(code), updatedAt: new Date().toISOString(), status: "building", lastCommit: commit });
  await kput(env, `dep:${rec.name}`, rec);
  await logActivity(env, auth.user.username, "deploy.update", `${rec.name} jadi v${version}`);
  return json({ deploy: rec });
}

export async function updateDeploy(env, auth, name, body) {
  needScope(auth, "deploy");
  await rateLimit(env, `dep:${auth.user.username}`, 30, 3600);
  const rec = await loadOwned(env, auth, name);
  const code = typeof body.code === "string" ? body.code : "";
  validateCode(env, rec.type, code);
  if (typeof body.description === "string") rec.description = body.description.trim().slice(0, 120);
  return commitVersion(env, auth, rec, code, `update ${rec.name}`);
}

export async function restoreDeploy(env, auth, name, body) {
  needScope(auth, "deploy");
  await rateLimit(env, `dep:${auth.user.username}`, 30, 3600);
  const rec = await loadOwned(env, auth, name);
  const sha = String(body.sha || "");
  if (!/^[0-9a-f]{7,40}$/.test(sha)) fail(400, "SHA versi nggak valid.");
  const old = await ghClient(env).getFile(pathFor(rec.type), sha);
  if (!old) fail(404, "Versi itu nggak ketemu.");
  return commitVersion(env, auth, rec, old.text, `restore ${rec.name} to ${sha.slice(0, 7)}`);
}

export async function deployHistory(env, auth, name) {
  needScope(auth, "read");
  const rec = await loadOwned(env, auth, name);
  return json({ history: await ghClient(env).history(pathFor(rec.type), rec.name, 20) });
}

async function removeDeploy(env, rec) {
  await ghClient(env).deleteBranch(rec.name);
  if (cfEnabled(env)) await cfPurge(env, rec.name).catch(() => {});
  await kdel(env, `dep:${rec.name}`);
  await kdel(env, `owned:${rec.owner}:${rec.name}`);
}

export async function deleteDeploy(env, auth, name) {
  needScope(auth, "delete");
  const rec = await loadOwned(env, auth, name);
  await removeDeploy(env, rec);
  await logActivity(env, auth.user.username, "deploy.delete", `Deploy ${rec.name} dihapus`);
  return json({ ok: true });
}

export async function deleteAllDeploys(env, username) {
  for (const k of await klist(env, `owned:${username}:`)) {
    const rec = await kget(env, `dep:${nameOfKey(k.name)}`);
    if (rec) await removeDeploy(env, rec);
    else await kdel(env, k.name);
  }
}

// ---------- status build
async function probe(rec) {
  // baru aja di-update: URL lama masih nyala, jadi jangan buru-buru bilang live
  if (Date.now() - Date.parse(rec.updatedAt) < 25000) return { status: "building", stage: "queued", source: "probe" };
  try {
    const res = await fetch(rec.url, {
      redirect: "manual",
      headers: { "user-agent": "boyw-status/2" },
      signal: AbortSignal.timeout(6000),
    });
    const text = res.status === 404 ? (await res.text()).slice(0, 4000) : "";
    if (res.status === 404 && /nothing\s+(is\s+)?here\s+yet/i.test(text)) {
      return { status: "building", stage: "build", source: "probe" };
    }
    return { status: "live", stage: "deploy", source: "probe" };
  } catch {
    return { status: "building", stage: "build", source: "probe" };
  }
}

export async function deployStatus(env, auth, name, url) {
  needScope(auth, "read");
  const rec = await loadOwned(env, auth, name);
  if (rec.status === "live" && url.searchParams.get("refresh") !== "1") {
    return json({ name: rec.name, status: "live", stage: "deploy", source: "cache" });
  }
  let result = cfEnabled(env) ? await cfStatus(env, rec.name, rec.lastCommit) : null;
  if (!result) result = await probe(rec);
  if (result.source === "probe" && result.status === "building" && Date.now() - Date.parse(rec.updatedAt) > 15 * 60 * 1000) {
    result = { status: "unknown", stage: "timeout", source: "probe" };
  }
  if (result.status !== rec.status) {
    rec.status = result.status;
    await kput(env, `dep:${rec.name}`, rec);
  }
  return json({ name: rec.name, ...result });
}
