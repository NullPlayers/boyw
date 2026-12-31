// github.js - bungkus GitHub REST API (bikin branch, commit file, riwayat)

import { HttpError, enc, dec } from "./util.js";

function b64ToText(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  return dec.decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function textToB64(text) {
  const bytes = enc.encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

export function ghClient(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO) {
    throw new HttpError(500, "Backend belum lengkap: GITHUB_TOKEN / GITHUB_OWNER / GITHUB_REPO belum diset.");
  }
  const base = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;

  const call = (path, init = {}) =>
    fetch(base + path, {
      ...init,
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "boyw-worker",
        "content-type": "application/json",
        ...(init.headers || {}),
      },
    });

  async function oops(res, what) {
    let detail = "";
    try {
      detail = (await res.json()).message || "";
    } catch {}
    const hint = res.status === 401 || res.status === 403 ? " (cek izin atau masa berlaku GITHUB_TOKEN)" : "";
    throw new HttpError(502, `GitHub gagal ${what}: ${res.status} ${detail}${hint}`.trim());
  }

  return {
    async refSha(branch) {
      const r = await call(`/git/ref/heads/${encodeURIComponent(branch)}`);
      if (r.status === 404) return null;
      if (!r.ok) await oops(r, "baca branch");
      return (await r.json()).object.sha;
    },

    // "ok" | "exists"
    async createBranch(name, sha) {
      const r = await call("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${name}`, sha }) });
      if (r.status === 422) return "exists";
      if (!r.ok) await oops(r, "bikin branch");
      return "ok";
    },

    async deleteBranch(name) {
      const r = await call(`/git/refs/heads/${encodeURIComponent(name)}`, { method: "DELETE" });
      if (!r.ok && r.status !== 404 && r.status !== 422) await oops(r, "hapus branch");
    },

    // { sha, text } atau null kalau file nggak ada
    async getFile(path, ref) {
      const r = await call(`/contents/${encPath(path)}?ref=${encodeURIComponent(ref)}`);
      if (r.status === 404) return null;
      if (!r.ok) await oops(r, "baca file");
      const j = await r.json();
      return { sha: j.sha, text: j.content ? b64ToText(j.content) : "" };
    },

    // balikin sha commit baru
    async putFile(path, text, branch, message, sha) {
      const body = { message, content: textToB64(text), branch };
      if (sha) body.sha = sha;
      const r = await call(`/contents/${encPath(path)}`, { method: "PUT", body: JSON.stringify(body) });
      if (!r.ok) await oops(r, "commit file");
      return (await r.json()).commit.sha;
    },

    async history(path, branch, n = 15) {
      const r = await call(`/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}&per_page=${n}`);
      if (!r.ok) await oops(r, "baca riwayat");
      return (await r.json()).map((c) => ({
        sha: c.sha,
        message: String(c.commit.message || "").split("\n")[0].slice(0, 120),
        date: c.commit.author && c.commit.author.date,
      }));
    },
  };
}
