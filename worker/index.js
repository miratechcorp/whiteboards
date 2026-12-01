// Whiteboard API and static file server (Cloudflare Worker).
// No template literals are used anywhere in this project, on purpose:
// the deploy step embeds these files as raw strings.
import INDEX_HTML from "./index.txt";
import APP_JS from "./app.txt";
import STYLES_CSS from "./styles.txt";
import SHAPES_JS from "./shapes.txt";

const MAX_SCENE_BYTES = 1900000;
const MAX_FILE_BYTES = 1900000;

// Guards for open sign-up, so one person can't use up the free plan.
// Owners (the addresses in ALLOWED_EMAILS) are exempt from the per-person
// limits; everyone is stopped by the database-wide guard.
const USER_QUOTA_BYTES = 8000000; // about 8 MB of boards and images per person
const MAX_BOARDS_PER_USER = 50;
const DB_SOFT_LIMIT_BYTES = 450000000; // D1 Free stops at 500 MB per database

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, SECURITY_HEADERS),
  });
}

function text(body, type) {
  return new Response(body, {
    headers: Object.assign({ "Content-Type": type, "Cache-Control": "no-cache" }, SECURITY_HEADERS),
  });
}

// ---------- Cloudflare Access JWT check ----------

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

let certCache = { keys: null, at: 0 };

async function getCerts(teamDomain, force) {
  const now = Date.now();
  if (!force && certCache.keys && now - certCache.at < 3600000) return certCache.keys;
  const res = await fetch("https://" + teamDomain + "/cdn-cgi/access/certs");
  if (!res.ok) throw new Error("certs " + res.status);
  const body = await res.json();
  certCache = { keys: body.keys || [], at: now };
  return certCache.keys;
}

async function verifyAccess(request, env) {
  if (env.AUTH_MODE === "off") return "test@local";
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = b64urlToJson(parts[0]);
    payload = b64urlToJson(parts[1]);
  } catch (e) {
    return null;
  }
  if (header.alg !== "RS256") return null;
  let keys = await getCerts(env.TEAM_DOMAIN, false);
  let jwk = keys.find(function (k) { return k.kid === header.kid; });
  if (!jwk) {
    keys = await getCerts(env.TEAM_DOMAIN, true);
    jwk = keys.find(function (k) { return k.kid === header.kid; });
  }
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  if (payload.iss !== "https://" + env.TEAM_DOMAIN) return null;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (aud.indexOf(env.POLICY_AUD) === -1) return null;
  const email = String(payload.email || "").toLowerCase();
  if (!email || email.indexOf("@") < 1) return null;
  if (isOpenSignup(env)) return email;
  if (ownerEmails(env).indexOf(email) === -1) return null;
  return email;
}

function ownerEmails(env) {
  return String(env.ALLOWED_EMAILS || "").toLowerCase().split(",").map(function (s) { return s.trim(); }).filter(Boolean);
}

function isOpenSignup(env) {
  return String(env.OPEN_SIGNUP || "").toLowerCase() === "true";
}

function isExempt(env, owner) {
  return ownerEmails(env).indexOf(owner) !== -1;
}

// How much this person stores, and how big the whole database is.
async function usage(env, owner) {
  const r = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM boards WHERE owner = ?1) AS boards, " +
    "(SELECT COALESCE(SUM(LENGTH(elements) + LENGTH(app_state) + COALESCE(LENGTH(thumbnail), 0)), 0) FROM boards WHERE owner = ?1) + " +
    "(SELECT COALESCE(SUM(LENGTH(f.data_url)), 0) FROM board_files f JOIN boards b ON b.id = f.board_id WHERE b.owner = ?1) AS used"
  ).bind(owner).all();
  const row = (r.results && r.results[0]) || {};
  return {
    boards: Number(row.boards) || 0,
    used: Number(row.used) || 0,
    dbSize: (r.meta && Number(r.meta.size_after)) || 0,
  };
}

function quotaError(env, owner, u, extra) {
  if (u.dbSize > DB_SOFT_LIMIT_BYTES) return json({ error: "storage_full" }, 507);
  if (!isExempt(env, owner) && u.used + extra > USER_QUOTA_BYTES) {
    return json({ error: "quota", used: u.used, limit: USER_QUOTA_BYTES }, 413);
  }
  return null;
}

// ---------- API ----------

function nowIso() {
  return new Date().toISOString();
}

async function readJson(request, limit) {
  const raw = await request.text();
  if (raw.length > limit) {
    const err = new Error("too_large");
    err.status = 413;
    throw err;
  }
  try {
    return JSON.parse(raw || "{}");
  } catch (e) {
    const err = new Error("bad_json");
    err.status = 400;
    throw err;
  }
}

function cleanName(name) {
  const s = String(name || "").trim().slice(0, 120);
  return s || "Untitled board";
}

async function getBoardRow(env, owner, id) {
  return env.DB.prepare("SELECT * FROM boards WHERE id = ? AND owner = ?").bind(id, owner).first();
}

async function handleApi(request, env, url) {
  const owner = await verifyAccess(request, env);
  if (!owner) return json({ error: "unauthorized" }, 401);

  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;
  const seg = path.split("/").filter(Boolean); // ["api", "boards", id, "files", fileId]

  if (path === "/api/me" && method === "GET") {
    if (isExempt(env, owner)) return json({ email: owner });
    const u = await usage(env, owner);
    return json({ email: owner, used: u.used, limit: USER_QUOTA_BYTES, boards: u.boards, maxBoards: MAX_BOARDS_PER_USER });
  }

  if (seg[1] !== "boards") return json({ error: "not_found" }, 404);

  // /api/boards
  if (seg.length === 2) {
    if (method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, name, thumbnail, created_at, updated_at FROM boards WHERE owner = ? ORDER BY updated_at DESC"
      ).bind(owner).all();
      return json({ boards: rows.results || [] });
    }
    if (method === "POST") {
      const body = await readJson(request, 10000);
      const u = await usage(env, owner);
      if (!isExempt(env, owner) && u.boards >= MAX_BOARDS_PER_USER) {
        return json({ error: "board_limit", limit: MAX_BOARDS_PER_USER }, 403);
      }
      const full = quotaError(env, owner, u, 0);
      if (full) return full;
      const id = crypto.randomUUID();
      const t = nowIso();
      const name = cleanName(body.name);
      await env.DB.prepare(
        "INSERT INTO boards (id, owner, name, elements, app_state, thumbnail, version, created_at, updated_at) VALUES (?, ?, ?, '[]', '{}', NULL, 0, ?, ?)"
      ).bind(id, owner, name, t, t).run();
      return json({ board: { id: id, name: name, created_at: t, updated_at: t } }, 201);
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  const id = seg[2];
  const row = await getBoardRow(env, owner, id);
  if (!row) return json({ error: "not_found" }, 404);

  // /api/boards/:id
  if (seg.length === 3) {
    if (method === "GET") {
      const files = await env.DB.prepare(
        "SELECT file_id, mime_type, data_url, created FROM board_files WHERE board_id = ?"
      ).bind(id).all();
      return json({
        board: {
          id: row.id,
          name: row.name,
          elements: JSON.parse(row.elements),
          appState: JSON.parse(row.app_state),
          version: row.version,
          updated_at: row.updated_at,
          files: (files.results || []).map(function (f) {
            return { id: f.file_id, mimeType: f.mime_type, dataURL: f.data_url, created: f.created };
          }),
        },
      });
    }
    if (method === "PUT") {
      const body = await readJson(request, MAX_SCENE_BYTES + 400000);
      if (typeof body.baseVersion !== "number") return json({ error: "baseVersion required" }, 400);
      const elements = JSON.stringify(Array.isArray(body.elements) ? body.elements : []);
      const appState = JSON.stringify(body.appState && typeof body.appState === "object" ? body.appState : {});
      if (elements.length > MAX_SCENE_BYTES) return json({ error: "too_large" }, 413);
      const thumb = typeof body.thumbnail === "string" && body.thumbnail.length < 300000 ? body.thumbnail : null;
      const oldSize = row.elements.length + row.app_state.length + (row.thumbnail ? row.thumbnail.length : 0);
      const newSize = elements.length + appState.length + (thumb !== null ? thumb.length : (row.thumbnail ? row.thumbnail.length : 0));
      if (newSize > oldSize) {
        const full = quotaError(env, owner, await usage(env, owner), newSize - oldSize);
        if (full) return full;
      }
      const t = nowIso();
      const next = body.baseVersion + 1;
      const res = await env.DB.prepare(
        "UPDATE boards SET elements = ?, app_state = ?, thumbnail = COALESCE(?, thumbnail), version = ?, updated_at = ? WHERE id = ? AND owner = ? AND version = ?"
      ).bind(elements, appState, thumb, next, t, id, owner, body.baseVersion).run();
      if (!res.meta || res.meta.changes !== 1) {
        const cur = await getBoardRow(env, owner, id);
        return json({ error: "conflict", version: cur ? cur.version : null }, 409);
      }
      return json({ version: next, updated_at: t });
    }
    if (method === "PATCH") {
      const body = await readJson(request, 10000);
      const name = cleanName(body.name);
      const t = nowIso();
      await env.DB.prepare("UPDATE boards SET name = ?, updated_at = ? WHERE id = ? AND owner = ?").bind(name, t, id, owner).run();
      return json({ name: name, updated_at: t });
    }
    if (method === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM board_files WHERE board_id = ?").bind(id),
        env.DB.prepare("DELETE FROM boards WHERE id = ? AND owner = ?").bind(id, owner),
      ]);
      return json({ ok: true });
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  // /api/boards/:id/files/:fileId
  if (seg.length === 5 && seg[3] === "files" && method === "PUT") {
    const fileId = seg[4].slice(0, 200);
    const body = await readJson(request, MAX_FILE_BYTES + 10000);
    const dataURL = String(body.dataURL || "");
    if (!dataURL.startsWith("data:")) return json({ error: "bad_file" }, 400);
    if (dataURL.length > MAX_FILE_BYTES) return json({ error: "too_large" }, 413);
    const full = quotaError(env, owner, await usage(env, owner), dataURL.length);
    if (full) return full;
    await env.DB.prepare(
      "INSERT OR REPLACE INTO board_files (board_id, file_id, mime_type, data_url, created) VALUES (?, ?, ?, ?, ?)"
    ).bind(id, fileId, String(body.mimeType || "application/octet-stream").slice(0, 100), dataURL, Number(body.created) || Date.now()).run();
    return json({ ok: true });
  }

  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env, url);
    } catch (e) {
      return json({ error: e.message || "server_error" }, e.status || 500);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);
    if (url.pathname === "/app.js") return text(APP_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/shapes.js") return text(SHAPES_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/styles.css") return text(STYLES_CSS, "text/css; charset=utf-8");
    return text(INDEX_HTML, "text/html; charset=utf-8");
  },
};
