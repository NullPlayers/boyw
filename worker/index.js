// index.js - router utama Worker BYOYW (API: /api/*)

import { HttpError, cors, json, fail, readJson, limits, kget } from "./util.js";
import {
  authenticate, register, login, logout, listTokens, createToken, revokeToken, changePassword,
  signoutAll, confirmPassword, removeUser, publicUser, needScope,
} from "./auth.js";
import {
  checkName, listDeploys, getDeploy, stats, createDeploy, updateDeploy, restoreDeploy,
  deployHistory, deleteDeploy, deleteAllDeploys, deployStatus,
} from "./deploys.js";
import { cfEnabled } from "./cf.js";

const VERSION = "2.0.0";

function projectInfo(env) {
  return {
    name: "BYOYW",
    version: VERSION,
    domain: env.PAGES_DOMAIN || "boyw.pages.dev",
    repo: env.GITHUB_OWNER && env.GITHUB_REPO ? `${env.GITHUB_OWNER}/${env.GITHUB_REPO}` : null,
    templateBranch: env.TEMPLATE_BRANCH || "template",
    registration: String(env.REGISTRATION || "open") !== "closed",
    limits: limits(env),
    features: { cloudflareStatus: cfEnabled(env) },
  };
}

async function route(request, env, ctx) {
  if (!env.BOYW) fail(500, "KV binding 'BOYW' belum diset di wrangler.toml.");
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const m = request.method;
  const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";

  // ---------- publik
  if (p === "/api/health" && m === "GET") return json({ ok: true, version: VERSION, time: new Date().toISOString() });
  if (p === "/api/project" && m === "GET") return json(projectInfo(env));
  if (p === "/api/register" && m === "POST") return register(env, request, ip);
  if (p === "/api/login" && m === "POST") return login(env, request, ip);
  if (!p.startsWith("/api/")) fail(404, "Endpoint nggak ada.");

  // ---------- butuh login (sesi website atau API token)
  const auth = await authenticate(env, request, ctx);

  if (p === "/api/me" && m === "GET") {
    return json({ user: publicUser(env, auth.user), via: auth.via, scopes: auth.scopes });
  }
  if (p === "/api/logout" && m === "POST") return logout(env, auth);
  if (p === "/api/stats" && m === "GET") return stats(env, auth);
  if (p === "/api/activity" && m === "GET") {
    needScope(auth, "read");
    return json({ activity: (await kget(env, `act:${auth.user.username}`)) || [] });
  }

  // akun
  if (p === "/api/account/password" && m === "POST") return changePassword(env, auth, await readJson(request));
  if (p === "/api/account/signout-all" && m === "POST") return signoutAll(env, auth);
  if (p === "/api/account" && m === "DELETE") {
    await confirmPassword(env, auth, (await readJson(request)).password);
    await deleteAllDeploys(env, auth.user.username);
    await removeUser(env, auth.user.username);
    return json({ ok: true });
  }

  // API token
  if (p === "/api/tokens" && m === "GET") return listTokens(env, auth);
  if (p === "/api/tokens" && m === "POST") return createToken(env, auth, await readJson(request));
  const tk = /^\/api\/tokens\/([a-z0-9]{8})$/.exec(p);
  if (tk && m === "DELETE") return revokeToken(env, auth, tk[1]);

  // deploy
  if (p === "/api/check-name" && m === "GET") return checkName(env, auth, url);
  if (p === "/api/deploys" && m === "GET") return listDeploys(env, auth, url);
  if (p === "/api/deploys" && m === "POST") return createDeploy(env, auth, await readJson(request));

  const dp = /^\/api\/deploys\/([a-z0-9-]{3,28})(?:\/(status|history|restore))?$/.exec(p);
  if (dp) {
    const [, name, sub] = dp;
    if (!sub && m === "GET") return getDeploy(env, auth, name);
    if (!sub && m === "PUT") return updateDeploy(env, auth, name, await readJson(request));
    if (!sub && m === "DELETE") return deleteDeploy(env, auth, name);
    if (sub === "status" && m === "GET") return deployStatus(env, auth, name, url);
    if (sub === "history" && m === "GET") return deployHistory(env, auth, name);
    if (sub === "restore" && m === "POST") return restoreDeploy(env, auth, name, await readJson(request));
  }

  return fail(404, "Endpoint nggak ada.");
}

export default {
  async fetch(request, env, ctx) {
    const headers = cors(env, request);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      const res = await route(request, env, ctx);
      for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
      return res;
    } catch (e) {
      if (e instanceof HttpError) {
        const extra = e.extra && e.extra.retryAfter ? { "retry-after": String(e.extra.retryAfter) } : {};
        return json({ error: e.message }, e.status, { ...headers, ...extra });
      }
      console.error(e && e.stack ? e.stack : e);
      return json({ error: "Server lagi error, coba lagi nanti." }, 500, headers);
    }
  },
};
