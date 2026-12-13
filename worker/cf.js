// cf.js - (opsional) status build & hapus deployment lewat Cloudflare API
// Aktif kalau CF_API_TOKEN, CF_ACCOUNT_ID, dan CF_PROJECT diset. Kalau nggak, backend pakai cara probe URL.

export const cfEnabled = (env) => Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID && env.CF_PROJECT);

const api = (env, path, init = {}) =>
  fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/pages/projects/${env.CF_PROJECT}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json", ...(init.headers || {}) },
  });

// cari deployment preview milik branch tertentu (terbaru dulu)
async function deploymentsOfBranch(env, branch) {
  const found = [];
  for (let page = 1; page <= 3; page++) {
    const r = await api(env, `/deployments?env=preview&page=${page}&per_page=25`);
    if (!r.ok) break;
    const list = (await r.json()).result || [];
    for (const d of list) {
      const meta = (d.deployment_trigger && d.deployment_trigger.metadata) || {};
      if (meta.branch === branch) found.push(d);
    }
    if (list.length < 25) break;
  }
  return found;
}

// -> { status: "queued"|"building"|"live"|"failed", stage, source } atau null kalau nggak bisa dicek
export async function cfStatus(env, branch, commitSha) {
  try {
    const list = await deploymentsOfBranch(env, branch);
    const d = list.find((x) => !commitSha || (x.deployment_trigger.metadata.commit_hash || "") === commitSha) || null;
    if (!d) return { status: "queued", stage: "queued", source: "cloudflare" };
    const ls = d.latest_stage || {};
    if (ls.status === "failure" || ls.status === "canceled") return { status: "failed", stage: ls.name, source: "cloudflare" };
    if (ls.name === "deploy" && ls.status === "success") return { status: "live", stage: "deploy", source: "cloudflare" };
    return { status: ls.name === "queued" ? "queued" : "building", stage: ls.name || "build", source: "cloudflare" };
  } catch {
    return null;
  }
}

// hapus semua deployment branch itu supaya subdomain-nya beneran mati
export async function cfPurge(env, branch) {
  const list = await deploymentsOfBranch(env, branch);
  for (const d of list) await api(env, `/deployments/${d.id}?force=true`, { method: "DELETE" });
  return list.length;
}
