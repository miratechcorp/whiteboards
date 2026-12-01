// Whiteboard API and static file server (Cloudflare Worker).
// No template literals are used anywhere in this project, on purpose:
// the deploy step embeds these files as raw strings.
import INDEX_HTML from "./index.txt";
import APP_JS from "./app.txt";
import STYLES_CSS from "./styles.txt";
import SHAPES_JS from "./shapes.txt";
import SHAPES_DATA_JS from "./shapes-data.txt";
import STICKIES_JS from "./stickies.txt";
import STORMING_JS from "./storming.txt";
import SESSION_JS from "./session.txt";
import { TEMPLATES, findTemplate, templateElements } from "./templates.js";
import { VOTE_TYPES } from "../public/storming.js";
import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { handleMcp } from "./mcp.js";

const MAX_SCENE_BYTES = 1900000;
const MAX_FILE_BYTES = 1900000;

// Guards for open sign-up, so one person can't use up the free plan.
// Owners (the addresses in ALLOWED_EMAILS) are exempt from the per-person
// limits; everyone is stopped by the database-wide guard.
const USER_QUOTA_BYTES = 8000000; // about 8 MB of boards and images per person
const MAX_BOARDS_PER_USER = 50;
const DB_SOFT_LIMIT_BYTES = 450000000; // D1 Free stops at 500 MB per database

// Sharing: people per board, and a plain check that an invite looks like an email.
const MAX_MEMBERS = 100;
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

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
  // Local testing only: no sign-in, and a header picks who you are.
  if (env.AUTH_MODE === "off") return cleanEmail(request.headers.get("X-Test-Email") || "test@local");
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
  if (domainAllowed(env, email)) return email;
  if (ownerEmails(env).indexOf(email) === -1) return null;
  return email;
}

// ALLOWED_EMAIL_DOMAIN (e.g. "miratechcorp.com", comma separated for several) lets anyone with an
// address on that exact domain in. ALLOWED_EMAILS still names owners, who have no storage limits.
function domainAllowed(env, email) {
  const at = String(email || "").lastIndexOf("@");
  if (at < 1) return false;
  const list = String(env.ALLOWED_EMAIL_DOMAIN || "").toLowerCase().split(",").map(function (s) { return s.trim().replace(/^@/, ""); }).filter(Boolean);
  return list.indexOf(String(email).slice(at + 1).toLowerCase()) !== -1;
}

function ownerEmails(env) {
  return String(env.ALLOWED_EMAILS || "").toLowerCase().split(",").map(function (s) { return s.trim(); }).filter(Boolean);
}

function isOpenSignup(env) {
  return String(env.OPEN_SIGNUP || "").toLowerCase() === "true";
}

// Whether this person may still use the app (checked again for agents, since
// a token outlives the sign-in that created it).
function isAllowed(env, email) {
  return isOpenSignup(env) || domainAllowed(env, email) || ownerEmails(env).indexOf(String(email || "").toLowerCase()) !== -1;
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

function quotaReason(env, owner, u, extra) {
  if (u.dbSize > DB_SOFT_LIMIT_BYTES) return "storage_full";
  if (!isExempt(env, owner) && u.used + extra > USER_QUOTA_BYTES) return "quota";
  return null;
}

function quotaError(env, owner, u, extra) {
  const r = quotaReason(env, owner, u, extra);
  if (r === "storage_full") return json({ error: "storage_full" }, 507);
  if (r === "quota") return json({ error: "quota", used: u.used, limit: USER_QUOTA_BYTES }, 413);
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

// Who may do what on a board: the owner, or someone the owner invited.
async function boardAccess(env, email, id) {
  const row = await env.DB.prepare("SELECT * FROM boards WHERE id = ?").bind(id).first();
  if (!row) return null;
  if (row.owner === email) return { row: row, role: "owner", status: "accepted" };
  const m = await env.DB.prepare("SELECT role, status FROM board_members WHERE board_id = ? AND email = ?").bind(id, email).first();
  if (!m) return null;
  return { row: row, role: m.role === "write" ? "write" : "read", status: m.status };
}

function roomStub(env, id) {
  return env.ROOMS.get(env.ROOMS.idFromName(id));
}

// Tell the board's live room that someone's access changed.
async function tellRoom(env, id, path, body) {
  try {
    await roomStub(env, id).fetch("https://room" + path, { method: "POST", body: JSON.stringify(body) });
  } catch (e) {
    // The room may not be running; nothing to tell then.
  }
}

async function listMembers(env, id) {
  const r = await env.DB.prepare(
    "SELECT email, role, status, created_at FROM board_members WHERE board_id = ? ORDER BY created_at, email"
  ).bind(id).all();
  return r.results || [];
}

function cleanEmail(e) {
  return String(e || "").trim().toLowerCase();
}

// Make a new empty board for this person, within their limits.
async function createBoard(env, me, rawName, template) {
  const tpl = findTemplate(template);
  if (tpl === undefined) return { error: "bad_template" };
  const u = await usage(env, me);
  if (!isExempt(env, me) && u.boards >= MAX_BOARDS_PER_USER) return { error: "board_limit", limit: MAX_BOARDS_PER_USER };
  const reason = quotaReason(env, me, u, 0);
  if (reason) return { error: reason, used: u.used, limit: USER_QUOTA_BYTES };
  const id = crypto.randomUUID();
  const t = nowIso();
  const name = cleanName(rawName);
  const elements = tpl ? JSON.stringify(templateElements(tpl.id)) : "[]";
  await env.DB.prepare(
    "INSERT INTO boards (id, owner, name, elements, app_state, thumbnail, version, created_at, updated_at) VALUES (?, ?, ?, ?, '{}', NULL, 0, ?, ?)"
  ).bind(id, me, name, elements, t, t).run();
  return { id: id, name: name, template: tpl ? tpl.id : null, created_at: t, updated_at: t };
}

// Store images an agent placed (icons), counted against the board owner's storage.
async function saveFiles(env, row, files) {
  const ids = Array.from(files.keys());
  const stmt = env.DB.prepare(
    "SELECT file_id FROM board_files WHERE board_id = ? AND file_id IN (" + ids.map(function () { return "?"; }).join(",") + ")"
  );
  const have = await stmt.bind.apply(stmt, [row.id].concat(ids)).all();
  const known = (have.results || []).map(function (r) { return r.file_id; });
  const todo = ids.filter(function (f) { return known.indexOf(f) === -1; });
  if (!todo.length) return;
  let extra = 0;
  todo.forEach(function (f) { extra += files.get(f).length; });
  const reason = quotaReason(env, row.owner, await usage(env, row.owner), extra);
  if (reason) {
    const err = new Error(reason === "quota" ? "The board owner's storage is full." : "The whiteboard's storage is full.");
    err.status = 413;
    throw err;
  }
  await env.DB.batch(todo.map(function (f) {
    return env.DB.prepare(
      "INSERT OR IGNORE INTO board_files (board_id, file_id, mime_type, data_url, created) VALUES (?, ?, 'image/svg+xml', ?, ?)"
    ).bind(row.id, f, files.get(f), Date.now());
  }));
}

async function handleApi(request, env, url) {
  const me = await verifyAccess(request, env);
  if (!me) return json({ error: "unauthorized" }, 401);

  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;
  const seg = path.split("/").filter(Boolean); // ["api", "boards", id, "files", fileId]

  if (path === "/api/me" && method === "GET") {
    if (isExempt(env, me)) return json({ email: me });
    const u = await usage(env, me);
    return json({ email: me, used: u.used, limit: USER_QUOTA_BYTES, boards: u.boards, maxBoards: MAX_BOARDS_PER_USER });
  }

  // /api/invites, /api/invites/:boardId/accept, /api/invites/:boardId/decline
  if (seg[1] === "invites") {
    if (seg.length === 2 && method === "GET") {
      const r = await env.DB.prepare(
        "SELECT b.id, b.name, b.owner, m.role, m.created_at FROM board_members m JOIN boards b ON b.id = m.board_id " +
        "WHERE m.email = ? AND m.status = 'pending' ORDER BY m.created_at DESC"
      ).bind(me).all();
      return json({ invites: r.results || [] });
    }
    if (seg.length === 4 && method === "POST" && seg[3] === "accept") {
      const res = await env.DB.prepare(
        "UPDATE board_members SET status = 'accepted' WHERE board_id = ? AND email = ?"
      ).bind(seg[2], me).run();
      if (!res.meta || res.meta.changes !== 1) return json({ error: "not_found" }, 404);
      return json({ ok: true });
    }
    if (seg.length === 4 && method === "POST" && seg[3] === "decline") {
      await env.DB.prepare("DELETE FROM board_members WHERE board_id = ? AND email = ? AND status = 'pending'").bind(seg[2], me).run();
      return json({ ok: true });
    }
    return json({ error: "not_found" }, 404);
  }

  // /api/agents and /api/agents/:grantId  (AI agents this person connected)
  if (seg[1] === "agents") {
    const oauth = env.OAUTH_PROVIDER;
    if (!oauth) return json({ agents: [] });
    const userId = encodeURIComponent(me);
    if (seg.length === 2 && method === "GET") {
      const agents = [];
      let cursor;
      for (let page = 0; page < 5; page++) {
        const r = await oauth.listUserGrants(userId, { limit: 100, cursor: cursor });
        (r.items || []).forEach(function (g) {
          const m = g.metadata || {};
          agents.push({ id: g.id, name: m.client || g.clientId, domain: m.domain || null, created: g.createdAt });
        });
        cursor = r.cursor;
        if (!cursor) break;
      }
      agents.sort(function (a, b) { return b.created - a.created; });
      return json({ agents: agents });
    }
    if (seg.length === 3 && method === "DELETE") {
      await oauth.revokeGrant(seg[2], userId);
      return json({ ok: true });
    }
    return json({ error: "not_found" }, 404);
  }

  if (path === "/api/templates" && method === "GET") {
    return json({ templates: TEMPLATES.map(function (t) { return { id: t.id, name: t.name, description: t.description }; }) });
  }

  if (seg[1] !== "boards") return json({ error: "not_found" }, 404);

  // /api/boards
  if (seg.length === 2) {
    if (method === "GET") {
      const rows = await env.DB.prepare(
        "SELECT id, name, thumbnail, created_at, updated_at FROM boards WHERE owner = ? ORDER BY updated_at DESC"
      ).bind(me).all();
      const shared = await env.DB.prepare(
        "SELECT b.id, b.name, b.thumbnail, b.created_at, b.updated_at, b.owner, m.role FROM board_members m " +
        "JOIN boards b ON b.id = m.board_id WHERE m.email = ? AND m.status = 'accepted' ORDER BY b.updated_at DESC"
      ).bind(me).all();
      return json({ boards: rows.results || [], shared: shared.results || [] });
    }
    if (method === "POST") {
      const body = await readJson(request, 10000);
      const b = await createBoard(env, me, body.name, body.template);
      if (b.error === "bad_template") return json(b, 400);
      if (b.error === "board_limit") return json(b, 403);
      if (b.error === "quota") return json(b, 413);
      if (b.error) return json({ error: b.error }, 507);
      return json({ board: b }, 201);
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  const id = seg[2];
  const acc = await boardAccess(env, me, id);
  if (!acc) return json({ error: "not_found" }, 404);
  const row = acc.row;
  if (acc.status !== "accepted") {
    return json({ error: "invite_pending", invite: { id: row.id, name: row.name, owner: row.owner, role: acc.role } }, 403);
  }
  const isOwner = acc.role === "owner";
  const canEdit = isOwner || acc.role === "write";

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
          owner: row.owner,
          role: acc.role,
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
    if (!isOwner) return json({ error: "forbidden" }, 403);
    if (method === "PATCH") {
      const body = await readJson(request, 10000);
      const name = cleanName(body.name);
      const t = nowIso();
      await env.DB.prepare("UPDATE boards SET name = ?, updated_at = ? WHERE id = ? AND owner = ?").bind(name, t, id, me).run();
      return json({ name: name, updated_at: t });
    }
    if (method === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM board_files WHERE board_id = ?").bind(id),
        env.DB.prepare("DELETE FROM board_members WHERE board_id = ?").bind(id),
        env.DB.prepare("DELETE FROM board_snapshots WHERE board_id = ?").bind(id),
        env.DB.prepare("DELETE FROM boards WHERE id = ? AND owner = ?").bind(id, me),
      ]);
      await tellRoom(env, id, "/reset", {});
      return json({ ok: true });
    }
    return json({ error: "method_not_allowed" }, 405);
  }

  // /api/boards/:id/ws  (live editing)
  if (seg.length === 4 && seg[3] === "ws") {
    if (String(request.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return json({ error: "expected_websocket" }, 426);
    }
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return json({ error: "bad_origin" }, 403);
    const hd = new Headers(request.headers);
    hd.set("X-Email", me);
    hd.set("X-Role", canEdit ? "write" : "read");
    hd.set("X-Board", id);
    return roomStub(env, id).fetch(new Request("https://room/ws", { headers: hd }));
  }

  // /api/boards/:id/thumbnail
  if (seg.length === 4 && seg[3] === "thumbnail" && method === "PUT") {
    if (!canEdit) return json({ error: "read_only" }, 403);
    const body = await readJson(request, 320000);
    const t = body.thumbnail;
    const thumb = typeof t === "string" && t.indexOf("data:image/") === 0 && t.length < 300000 ? t : null;
    await env.DB.prepare("UPDATE boards SET thumbnail = ? WHERE id = ?").bind(thumb, id).run();
    return json({ ok: true });
  }

  // /api/boards/:id/members and /api/boards/:id/members/:email
  if (seg[3] === "members") {
    if (seg.length === 4) {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      if (method === "GET") return json({ members: await listMembers(env, id) });
      if (method === "POST") {
        const body = await readJson(request, 20000);
        const role = body.role === "write" ? "write" : "read";
        const raw = Array.isArray(body.emails) ? body.emails : [body.email];
        const list = [];
        for (let i = 0; i < raw.length && i < MAX_MEMBERS; i++) {
          const e = cleanEmail(raw[i]);
          if (!e) continue;
          if (e.length > 254 || !EMAIL_RE.test(e)) return json({ error: "bad_email", email: e }, 400);
          if (e === row.owner) return json({ error: "self" }, 400);
          if (list.indexOf(e) === -1) list.push(e);
        }
        if (!list.length) return json({ error: "no_email" }, 400);
        const current = await listMembers(env, id);
        const have = current.map(function (m) { return m.email; });
        const added = list.filter(function (e) { return have.indexOf(e) === -1; }).length;
        if (current.length + added > MAX_MEMBERS) return json({ error: "member_limit", limit: MAX_MEMBERS }, 403);
        const t = nowIso();
        await env.DB.batch(list.map(function (e) {
          return env.DB.prepare(
            "INSERT INTO board_members (board_id, email, role, status, invited_by, created_at) VALUES (?, ?, ?, 'pending', ?, ?) " +
            "ON CONFLICT(board_id, email) DO UPDATE SET role = excluded.role"
          ).bind(id, e, role, me, t);
        }));
        for (let i = 0; i < list.length; i++) {
          if (have.indexOf(list[i]) !== -1) await tellRoom(env, id, "/member", { email: list[i], role: role });
        }
        return json({ members: await listMembers(env, id) });
      }
      return json({ error: "method_not_allowed" }, 405);
    }
    if (seg.length === 5) {
      let email;
      try { email = cleanEmail(decodeURIComponent(seg[4])); } catch (e) { return json({ error: "bad_email" }, 400); }
      const leaving = method === "DELETE" && email === me;
      if (!isOwner && !leaving) return json({ error: "forbidden" }, 403);
      if (method === "PATCH") {
        const body = await readJson(request, 1000);
        const role = body.role === "write" ? "write" : "read";
        const res = await env.DB.prepare("UPDATE board_members SET role = ? WHERE board_id = ? AND email = ?").bind(role, id, email).run();
        if (!res.meta || res.meta.changes !== 1) return json({ error: "not_found" }, 404);
        await tellRoom(env, id, "/member", { email: email, role: role });
        return json({ members: await listMembers(env, id) });
      }
      if (method === "DELETE") {
        await env.DB.prepare("DELETE FROM board_members WHERE board_id = ? AND email = ?").bind(id, email).run();
        await tellRoom(env, id, "/member", { email: email, role: null });
        return isOwner ? json({ members: await listMembers(env, id) }) : json({ ok: true });
      }
      return json({ error: "method_not_allowed" }, 405);
    }
    return json({ error: "not_found" }, 404);
  }

  // /api/boards/:id/snapshots, .../snapshots/:snapId/restore  (history)
  if (seg[3] === "snapshots") {
    if (!canEdit) return json({ error: "forbidden" }, 403);
    if (seg.length === 4 && method === "GET") {
      const r = await env.DB.prepare(
        "SELECT id, created_at, created_by, label, kind, item_count FROM board_snapshots WHERE board_id = ? ORDER BY created_at DESC LIMIT 50"
      ).bind(id).all();
      return json({ snapshots: r.results || [], canRestore: isOwner });
    }
    if (seg.length === 4 && method === "POST") {
      const body = await readJson(request, 2000);
      const res = await roomStub(env, id).fetch("https://room/snapshot", {
        method: "POST", body: JSON.stringify({ board: id, by: me, label: String(body.label || "").slice(0, 80) }),
      });
      return json(await res.json(), res.status);
    }
    if (seg.length === 6 && seg[5] === "restore" && method === "POST") {
      if (!isOwner) return json({ error: "forbidden" }, 403);
      const res = await roomStub(env, id).fetch("https://room/restore", {
        method: "POST", body: JSON.stringify({ board: id, by: me, snapshot: seg[4] }),
      });
      return json(await res.json(), res.status);
    }
    return json({ error: "not_found" }, 404);
  }

  // /api/boards/:id/files/:fileId
  if (seg.length === 5 && seg[3] === "files") {
    const fileId = seg[4].slice(0, 200);
    if (method === "GET") {
      const f = await env.DB.prepare(
        "SELECT file_id, mime_type, data_url, created FROM board_files WHERE board_id = ? AND file_id = ?"
      ).bind(id, fileId).first();
      if (!f) return json({ error: "not_found" }, 404);
      return json({ file: { id: f.file_id, mimeType: f.mime_type, dataURL: f.data_url, created: f.created } });
    }
    if (method === "PUT") {
      if (!canEdit) return json({ error: "read_only" }, 403);
      const body = await readJson(request, MAX_FILE_BYTES + 10000);
      const dataURL = String(body.dataURL || "");
      if (!dataURL.startsWith("data:")) return json({ error: "bad_file" }, 400);
      if (dataURL.length > MAX_FILE_BYTES) return json({ error: "too_large" }, 413);
      // Images count against the board owner's storage.
      const full = quotaError(env, row.owner, await usage(env, row.owner), dataURL.length);
      if (full) return full;
      await env.DB.prepare(
        "INSERT OR REPLACE INTO board_files (board_id, file_id, mime_type, data_url, created) VALUES (?, ?, ?, ?, ?)"
      ).bind(id, fileId, String(body.mimeType || "application/octet-stream").slice(0, 100), dataURL, Number(body.created) || Date.now()).run();
      return json({ ok: true });
    }
  }

  return json({ error: "not_found" }, 404);
}

// ---------- Connecting an AI agent (OAuth consent page) ----------
//
// An MCP client (Claude, Claude Code, ...) sends the person here. Cloudflare
// Access signs them in as usual; this page asks whether the agent may work on
// the whiteboard as them. The agent then gets a token that carries only their
// email, so it has exactly their access.

const SCOPES = ["whiteboard", "offline_access"];

function esc(v) {
  return String(v === undefined || v === null ? "" : v).replace(/[&<>"']/g, function (ch) { return "&#" + ch.charCodeAt(0) + ";"; });
}

function page(title, body, headers, status) {
  const h = headers || new Headers();
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Cache-Control", "no-store");
  h.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  Object.keys(SECURITY_HEADERS).forEach(function (k) { h.set(k, SECURITY_HEADERS[k]); });
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>" + esc(title) + "</title><style>" +
    "body{font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f5f5f7;color:#1e1e1e}" +
    ".card{max-width:460px;margin:8vh auto;background:#fff;border-radius:14px;padding:28px;box-shadow:0 2px 16px rgba(0,0,0,.08)}" +
    "h1{font-size:21px;margin:0 0 12px}ul{padding-left:20px}li{margin:4px 0}.muted{color:#666;font-size:14px}" +
    ".warn{background:#fff4e6;border-radius:8px;padding:10px 12px;font-size:14px}" +
    ".row{display:flex;gap:10px;margin-top:20px}button{font:inherit;padding:9px 18px;border-radius:8px;border:1px solid #ccc;background:#fff;cursor:pointer}" +
    "button.primary{background:#0045DA;border-color:#0045DA;color:#fff}" +
    "@media (prefers-color-scheme:dark){body{background:#121212;color:#eee}.card{background:#1e1e1e}.muted{color:#aaa}.warn{background:#3b2a12}button{background:#2a2a2a;color:#eee;border-color:#444}}" +
    '</style></head><body><div class="card">' + body + "</div></body></html>";
  return new Response(html, { status: status || 200, headers: h });
}

function authError(e) {
  if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
  if (e instanceof AuthorizationError || e instanceof CimdFetchError) {
    const msg = e instanceof AuthorizationError ? (e.description || e.message) : "This app could not be verified.";
    return page("Can't connect", "<h1>Can't connect this agent</h1><p>" + esc(msg) + "</p><p class=\"muted\">Start connecting again from the agent.</p>", null, 400);
  }
  throw e;
}

async function handleAuthorize(request, env) {
  const me = await verifyAccess(request, env);
  if (!me) return page("Sign in", "<h1>Please sign in</h1><p>Open the whiteboard, sign in, then connect the agent again.</p>", null, 401);
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === "GET") {
      const req = await oauth.parseAuthRequest(request);
      const d = await oauth.describeConsent(req);
      const consent = await oauth.beginConsent(req);
      const scopes = (d.scope || []).filter(function (x) { return SCOPES.indexOf(x) !== -1; });
      const who = d.clientDomain
        ? "Published by <strong>" + esc(d.clientDomain) + "</strong>."
        : "This app named itself; the name isn't verified.";
      const body =
        "<h1>Let " + esc(d.clientName) + " use your whiteboard?</h1>" +
        "<p>It will work as <strong>" + esc(me) + "</strong> and can do only what you can:</p>" +
        "<ul><li>See your boards and the boards shared with you</li>" +
        "<li>Add, move, change and delete things on boards you can edit, live for everyone on the board</li>" +
        "<li>Create new boards for you</li></ul>" +
        "<p class=\"muted\">It can't share boards, invite people or delete boards. You can disconnect it any time on the Boards page.</p>" +
        "<p class=\"muted\">" + who + " Access goes to <strong>" + esc(d.redirectHost) + "</strong>.</p>" +
        (d.redirectIsLoopback ? '<p class="warn">This sends access to an app on your computer. Continue only if you just started connecting from it.</p>' : "") +
        '<form method="post"><input type="hidden" name="handle" value="' + esc(consent.handle) + '">' +
        scopes.map(function (x) { return '<input type="hidden" name="scope" value="' + esc(x) + '">'; }).join("") +
        '<div class="row"><button class="primary" name="decision" value="approve">Allow</button>' +
        '<button name="decision" value="deny">Deny</button></div></form>';
      return page("Connect " + d.clientName, body, consent.headers);
    }
    if (request.method === "POST") {
      const form = await request.formData();
      const handle = String(form.get("handle") || "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      let scope = form.getAll("scope").map(String).filter(function (x) { return SCOPES.indexOf(x) !== -1; });
      if (!scope.length) scope = ["whiteboard"];
      const approved = await oauth.approveConsent(request, handle, { scope: scope });
      const d = await oauth.describeConsent(approved.request);
      const done = await oauth.completeAuthorization({
        request: approved.request,
        userId: encodeURIComponent(me),
        metadata: { client: String(d.clientName || "").slice(0, 200), domain: d.clientDomain || null },
        scope: approved.request.scope,
        props: { email: me },
      });
      approved.headers.set("Location", done.redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  } catch (e) {
    return authError(e);
  }
}

// The agent's endpoint (/mcp). The OAuth library has already checked the token.
const mcpApi = {
  fetch: function (request, env, ctx) {
    const email = ctx && ctx.props ? ctx.props.email : null;
    return handleMcp(request, env, email, {
      boardAccess: boardAccess,
      roomStub: roomStub,
      createBoard: createBoard,
      saveFiles: saveFiles,
      isAllowed: isAllowed,
    });
  },
};

// ---------- Live room (one Durable Object per board) ----------
//
// Everyone on a board connects here over a WebSocket. The room keeps the
// board in memory, merges changes element by element (the higher version
// wins, ties go to the lower versionNonce, as Excalidraw does), passes them
// on to everyone else, and writes the board to D1 a couple of seconds after
// the last change. It uses the hibernation API, so an idle room costs nothing.

const CURSOR_COLORS = ["#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5", "#0c8599", "#e8590c", "#6741d9", "#c2255c", "#5c940d"];
const MAX_SOCKETS_PER_ROOM = 200;
const FLUSH_DELAY_MS = 2000;
const KEEP_DELETED_MS = 86400000;
const SNAPSHOT_EVERY_MS = 10 * 60000;      // an automatic snapshot at most every 10 minutes of editing
const SNAPSHOT_KEEP_MIN = 3;               // always keep the newest few...
const SNAPSHOT_KEEP_MAX = 20;              // ...and at most this many per board...
const SNAPSHOT_BYTES_PER_BOARD = 3000000;  // ...within about 3 MB per board
const MAX_DOTS = 20;
const MAX_TIMER_SECONDS = 4 * 3600;

function liveCount(list) {
  let n = 0;
  for (let i = 0; i < list.length; i++) if (!list[i].isDeleted) n++;
  return n;
}

function finite(v, min, max) {
  return typeof v === "number" && isFinite(v) && v >= min && v <= max;
}

function randInt() {
  return crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
}

function colorFor(email) {
  let h = 0;
  for (let i = 0; i < email.length; i++) h = (h * 31 + email.charCodeAt(i)) >>> 0;
  return CURSOR_COLORS[h % CURSOR_COLORS.length];
}

function byIndex(a, b) {
  const x = a.index, y = b.index;
  if (x && y) return x < y ? -1 : (x > y ? 1 : 0);
  if (x) return -1;
  if (y) return 1;
  return 0;
}

function peerInfo(a) {
  return { id: a.id, name: a.name, color: a.color, role: a.role };
}

function sameEl(a, b) {
  return a.version === b.version && a.versionNonce === b.versionNonce && !a.isDeleted === !b.isDeleted;
}

export class BoardRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.scene = null;
    this.appState = {};
    this.boardId = null;
    this.owner = null;
    this.loading = null;
    this.dirty = false;
    this.flushTimer = null;
    this.storedSize = 0;
    this.q = null;
    this.dbSize = 0;
    this.savedCount = 0;
    this.lastSnap = undefined;
    this.skipGuard = false;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  load(boardId) {
    if (this.scene && this.boardId === boardId) return Promise.resolve(true);
    if (!this.loading) {
      const self = this;
      this.loading = this.env.DB.prepare("SELECT owner, elements, app_state FROM boards WHERE id = ?").bind(boardId).first().then(function (row) {
        self.loading = null;
        if (!row) return false;
        const map = new Map();
        JSON.parse(row.elements || "[]").forEach(function (el) { if (el && el.id) map.set(el.id, el); });
        self.scene = map;
        self.boardId = boardId;
        self.owner = row.owner;
        self.appState = JSON.parse(row.app_state || "{}");
        self.storedSize = (row.elements || "").length + (row.app_state || "").length;
        self.savedCount = liveCount(Array.from(map.values()));
        return true;
      }, function (e) {
        self.loading = null;
        throw e;
      });
    }
    return this.loading;
  }

  sceneList() {
    return Array.from(this.scene.values()).sort(byIndex);
  }

  broadcast(msg, except) {
    const s = JSON.stringify(msg);
    this.ctx.getWebSockets().forEach(function (ws) {
      if (ws === except) return;
      try { ws.send(s); } catch (e) { /* closing */ }
    });
  }

  tellWriters(msg) {
    const s = JSON.stringify(msg);
    this.ctx.getWebSockets().forEach(function (ws) {
      const a = ws.deserializeAttachment();
      if (!a || a.role !== "write") return;
      try { ws.send(s); } catch (e) { /* closing */ }
    });
  }

  // ----- session: facilitator, timer, dot voting -----

  session() {
    if (!this.appState.session || typeof this.appState.session !== "object") this.appState.session = {};
    return this.appState.session;
  }

  // The facilitator is whoever's socket is marked as leading, so it survives the room sleeping.
  leaderInfo() {
    let out = null;
    this.ctx.getWebSockets().forEach(function (ws) {
      const a = ws.deserializeAttachment();
      if (a && a.leading && !out) out = { leader: { id: a.id, name: a.name }, view: a.view || null };
    });
    return out || { leader: null, view: null };
  }

  voteSummary(email) {
    const s = this.session();
    const votes = s.votes || {};
    const counts = {};
    const mine = {};
    let used = 0;
    Object.keys(votes).forEach(function (id) {
      const v = votes[id] || {};
      let n = 0;
      Object.keys(v).forEach(function (e) { n += v[e]; });
      if (n) counts[id] = n;
      if (v[email]) { mine[id] = v[email]; used += v[email]; }
    });
    const voting = s.voting || null;
    return { voting: voting, counts: counts, mine: mine, left: voting && voting.open ? Math.max(0, voting.dots - used) : 0 };
  }

  sendVotes() {
    const self = this;
    this.ctx.getWebSockets().forEach(function (ws) {
      const a = ws.deserializeAttachment();
      if (!a) return;
      try { ws.send(JSON.stringify(Object.assign({ type: "votes" }, self.voteSummary(a.email)))); } catch (e) { /* closing */ }
    });
  }

  sessionFor(email) {
    const li = this.leaderInfo();
    return { leader: li.leader, view: li.view, timer: this.session().timer || null, votes: this.voteSummary(email), now: Date.now() };
  }

  // ----- history -----

  async lastSnapshot() {
    if (this.lastSnap === undefined) {
      const row = await this.env.DB.prepare(
        "SELECT created_at FROM board_snapshots WHERE board_id = ? ORDER BY created_at DESC LIMIT 1"
      ).bind(this.boardId).first();
      this.lastSnap = row ? Date.parse(row.created_at) : 0;
    }
    return this.lastSnap;
  }

  async saveSnapshot(elements, appState, label, kind, by) {
    const live = elements.filter(function (el) { return !el.isDeleted; });
    const data = JSON.stringify(live);
    const app = JSON.stringify({ viewBackgroundColor: appState.viewBackgroundColor, gridModeEnabled: !!appState.gridModeEnabled });
    const id = crypto.randomUUID();
    const t = nowIso();
    await this.env.DB.prepare(
      "INSERT INTO board_snapshots (id, board_id, created_at, created_by, label, kind, elements, app_state, item_count, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, this.boardId, t, by || "", label, kind, data, app, live.length, data.length + app.length).run();
    this.lastSnap = Date.parse(t);
    await this.pruneSnapshots();
    return { id: id, created_at: t, label: label, kind: kind, item_count: live.length };
  }

  // Keep the newest few always, then as many as fit in the per-board allowance.
  async pruneSnapshots() {
    const r = await this.env.DB.prepare(
      "SELECT id, size FROM board_snapshots WHERE board_id = ? ORDER BY created_at DESC"
    ).bind(this.boardId).all();
    const rows = r.results || [];
    let total = 0;
    const drop = [];
    rows.forEach(function (row, i) {
      total += Number(row.size) || 0;
      if (i >= SNAPSHOT_KEEP_MIN && (i >= SNAPSHOT_KEEP_MAX || total > SNAPSHOT_BYTES_PER_BOARD)) drop.push(row.id);
    });
    if (!drop.length) return;
    const db = this.env.DB;
    await db.batch(drop.map(function (sid) { return db.prepare("DELETE FROM board_snapshots WHERE id = ?").bind(sid); }));
  }

  // Before saving: if most of the board just disappeared, keep what was saved before;
  // otherwise take a snapshot every so often while people edit.
  async autoSnapshot(list) {
    if (this.dbSize > DB_SOFT_LIMIT_BYTES) return;
    const count = liveCount(list);
    const skip = this.skipGuard;
    this.skipGuard = false;
    try {
      if (!skip && this.savedCount >= 6 && count < this.savedCount * 0.5) {
        const row = await this.env.DB.prepare("SELECT elements, app_state FROM boards WHERE id = ?").bind(this.boardId).first();
        if (row) {
          await this.saveSnapshot(JSON.parse(row.elements || "[]"), JSON.parse(row.app_state || "{}"),
            "Before " + (this.savedCount - count) + " items were removed", "auto", "");
        }
        return;
      }
      if (count && Date.now() - (await this.lastSnapshot()) >= SNAPSHOT_EVERY_MS) {
        await this.saveSnapshot(list, this.appState, "Autosave", "auto", "");
      }
    } catch (e) {
      // History is a safety net; saving the board matters more.
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/snapshot" && request.method === "POST") {
      const body = await request.json();
      if (!(await this.load(String(body.board || "")))) return Response.json({ error: "not_found" }, { status: 404 });
      if (this.dbSize > DB_SOFT_LIMIT_BYTES) return Response.json({ error: "storage_full" }, { status: 507 });
      const snap = await this.saveSnapshot(this.sceneList(), this.appState, String(body.label || "").trim() || "Saved by hand", "manual", String(body.by || ""));
      return Response.json({ snapshot: snap });
    }
    if (url.pathname === "/restore" && request.method === "POST") {
      const body = await request.json();
      if (!(await this.load(String(body.board || "")))) return Response.json({ error: "not_found" }, { status: 404 });
      const row = await this.env.DB.prepare(
        "SELECT elements, app_state, label, created_at FROM board_snapshots WHERE id = ? AND board_id = ?"
      ).bind(String(body.snapshot || ""), this.boardId).first();
      if (!row) return Response.json({ error: "not_found" }, { status: 404 });
      // Keep the board as it is now, so the restore itself can be undone.
      await this.saveSnapshot(this.sceneList(), this.appState, "Before restoring \u201c" + row.label + "\u201d", "restore", String(body.by || ""));
      const snap = JSON.parse(row.elements || "[]");
      const want = new Map();
      snap.forEach(function (el) { if (el && el.id) want.set(el.id, el); });
      const now = Date.now();
      const changes = [];
      this.scene.forEach(function (cur) {
        if (!cur.isDeleted && !want.has(cur.id)) {
          changes.push(Object.assign({}, cur, { isDeleted: true, version: (cur.version || 0) + 1, versionNonce: randInt(), updated: now }));
        }
      });
      const scene = this.scene;
      want.forEach(function (el) {
        const cur = scene.get(el.id);
        if (cur && sameEl(cur, el)) return;
        const v = Math.max(cur ? cur.version || 0 : 0, el.version || 0) + 1;
        changes.push(Object.assign({}, el, { isDeleted: false, version: v, versionNonce: randInt(), updated: now }));
      });
      changes.forEach(function (el) { scene.set(el.id, el); });
      const app = JSON.parse(row.app_state || "{}");
      const next = { viewBackgroundColor: typeof app.viewBackgroundColor === "string" ? app.viewBackgroundColor : this.appState.viewBackgroundColor, gridModeEnabled: !!app.gridModeEnabled };
      this.appState = Object.assign({}, this.appState, next);
      if (changes.length) this.broadcast({ type: "update", elements: changes });
      this.broadcast({ type: "app", appState: next });
      this.broadcast({ type: "restored", label: row.label, created_at: row.created_at });
      this.skipGuard = true;
      this.dirty = true;
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      await this.flush();
      return Response.json({ ok: true, changed: changes.length, saved: !this.dirty });
    }
    if (url.pathname === "/ws") {
      const email = request.headers.get("X-Email") || "";
      const role = request.headers.get("X-Role") === "write" ? "write" : "read";
      const board = request.headers.get("X-Board") || "";
      if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_ROOM) return new Response("Room full", { status: 503 });
      if (!(await this.load(board))) return new Response("Not found", { status: 404 });
      const pair = new WebSocketPair();
      const server = pair[1];
      const att = { id: crypto.randomUUID().slice(0, 8), email: email, name: email.split("@")[0], color: colorFor(email), role: role, board: board };
      this.ctx.acceptWebSocket(server, [email]);
      server.serializeAttachment(att);
      const peers = [];
      this.ctx.getWebSockets().forEach(function (ws) {
        if (ws === server) return;
        const a = ws.deserializeAttachment();
        if (a) peers.push(peerInfo(a));
      });
      server.send(JSON.stringify({ type: "init", elements: this.sceneList(), appState: this.appState, you: peerInfo(att), role: role, peers: peers, session: this.sessionFor(email) }));
      this.broadcast({ type: "join", peer: peerInfo(att) }, server);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    // The agent endpoint reads the live board here (the database can be a couple of seconds behind).
    if (url.pathname === "/scene" && request.method === "GET") {
      if (!(await this.load(url.searchParams.get("board") || ""))) return new Response("Not found", { status: 404 });
      return Response.json({ elements: Array.from(this.scene.values()), votes: this.session().votes || {} });
    }
    // ...and changes it here, merged like any editor's changes and passed on to everyone live.
    if (url.pathname === "/apply" && request.method === "POST") {
      const body = await request.json();
      if (!(await this.load(String(body.board || "")))) return Response.json({ error: "not_found" }, { status: 404 });
      const els = Array.isArray(body.elements) ? body.elements.slice(0, 5000) : [];
      const winners = [];
      const rejected = [];
      let extra = 0;
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (!el || typeof el !== "object" || typeof el.id !== "string" || el.id.length > 100 || typeof el.version !== "number") continue;
        const cur = this.scene.get(el.id);
        if (!cur || el.version > cur.version || (el.version === cur.version && (el.versionNonce || 0) < (cur.versionNonce || 0))) {
          winners.push(el);
          extra += JSON.stringify(el).length - (cur ? JSON.stringify(cur).length : 0);
        } else {
          rejected.push(el.id);
        }
      }
      if (extra > 0) {
        if (this.storedSize + extra > MAX_SCENE_BYTES) return Response.json({ error: "too_large" }, { status: 413 });
        const problem = await this.quotaProblem(extra);
        if (problem) return Response.json({ error: problem }, { status: 413 });
      }
      const scene = this.scene;
      winners.forEach(function (el) { scene.set(el.id, el); });
      if (winners.length) {
        this.broadcast({ type: "update", elements: winners });
        this.markDirty();
      }
      return Response.json({ accepted: winners.length, rejected: rejected });
    }
    if (url.pathname === "/member" && request.method === "POST") {
      const body = await request.json();
      const self = this;
      this.ctx.getWebSockets(String(body.email || "")).forEach(function (ws) {
        try {
          if (!body.role) {
            ws.send(JSON.stringify({ type: "removed" }));
            ws.close(4003, "removed");
            return;
          }
          const a = ws.deserializeAttachment();
          a.role = body.role === "write" ? "write" : "read";
          const stopped = a.leading && a.role !== "write";
          if (stopped) { a.leading = false; a.view = null; }
          ws.serializeAttachment(a);
          ws.send(JSON.stringify({ type: "role", role: a.role }));
          if (stopped) self.broadcast({ type: "lead", leader: null });
        } catch (e) { /* closing */ }
      });
      return new Response("ok");
    }
    if (url.pathname === "/reset" && request.method === "POST") {
      this.ctx.getWebSockets().forEach(function (ws) {
        try { ws.send(JSON.stringify({ type: "deleted" })); ws.close(4004, "deleted"); } catch (e) { /* closing */ }
      });
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      this.scene = null;
      this.dirty = false;
      return new Response("ok");
    }
    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== "string" || data.length > 4000000) return;
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    const a = ws.deserializeAttachment();
    if (!a || !m) return;

    if (m.type === "pointer") {
      const p = m.pointer || {};
      if (typeof p.x !== "number" || typeof p.y !== "number") return;
      this.broadcast({
        type: "pointer", id: a.id,
        pointer: { x: p.x, y: p.y, tool: p.tool === "laser" ? "laser" : "pointer" },
        button: m.button === "down" ? "down" : "up",
      }, ws);
      return;
    }
    if (m.type === "view") {
      // The facilitator's view, passed on so everyone following sees the same area.
      const v = m.view || {};
      if (!a.leading || !finite(v.x, -1e7, 1e7) || !finite(v.y, -1e7, 1e7) || !finite(v.w, 1, 1e7) || !finite(v.h, 1, 1e7)) return;
      a.view = { x: v.x, y: v.y, w: v.w, h: v.h };
      ws.serializeAttachment(a);
      this.broadcast({ type: "view", id: a.id, view: a.view }, ws);
      return;
    }
    if (m.type === "vote") {
      // Anyone on the board may vote, viewers too, while a round is open.
      if (!(await this.load(a.board))) return;
      const s = this.session();
      const voting = s.voting;
      const id = String(m.id || "");
      const el = this.scene.get(id);
      const kind = el && el.customData && el.customData.sticky;
      if (!voting || !voting.open || !el || el.isDeleted || VOTE_TYPES.indexOf(kind) === -1) {
        ws.send(JSON.stringify(Object.assign({ type: "votes" }, this.voteSummary(a.email))));
        return;
      }
      const votes = s.votes || (s.votes = {});
      const sum = this.voteSummary(a.email);
      const v = votes[id] || {};
      if (m.delta > 0) {
        if (sum.left <= 0) { ws.send(JSON.stringify(Object.assign({ type: "votes" }, sum))); return; }
        v[a.email] = (v[a.email] || 0) + 1;
        votes[id] = v;
      } else {
        if (!v[a.email]) return;
        v[a.email]--;
        if (!v[a.email]) delete v[a.email];
        if (Object.keys(v).length) votes[id] = v; else delete votes[id];
      }
      this.sendVotes();
      this.markDirty();
      return;
    }
    if (m.type !== "update" && m.type !== "app" && m.type !== "lead" && m.type !== "timer" && m.type !== "voting") return;
    if (a.role !== "write") {
      if (m.type === "lead" || m.type === "timer" || m.type === "voting") {
        ws.send(JSON.stringify({ type: "error", error: "editors_only" }));
        return;
      }
      ws.send(JSON.stringify({ type: "error", error: "read_only" }));
      return;
    }
    if (m.type === "lead") {
      // One facilitator at a time: taking the lead hands it over from whoever had it.
      const me = a.id;
      let changed = false;
      this.ctx.getWebSockets().forEach(function (w) {
        const b = w.deserializeAttachment();
        if (!b) return;
        const want = !!m.on && b.id === me;
        if (!!b.leading !== want) {
          b.leading = want;
          b.view = want && m.view && finite(m.view.x, -1e7, 1e7) && finite(m.view.y, -1e7, 1e7) && finite(m.view.w, 1, 1e7) && finite(m.view.h, 1, 1e7)
            ? { x: m.view.x, y: m.view.y, w: m.view.w, h: m.view.h } : null;
          w.serializeAttachment(b);
          changed = true;
        }
      });
      if (changed) {
        const li = this.leaderInfo();
        this.broadcast({ type: "lead", leader: li.leader, view: li.view });
      }
      return;
    }

    if (!(await this.load(a.board))) return;

    if (m.type === "timer") {
      const s = this.session();
      const now = Date.now();
      let t = s.timer || null;
      if (m.action === "start") {
        const secs = Math.round(Number(m.seconds));
        if (!finite(secs, 10, MAX_TIMER_SECONDS)) return;
        t = { label: String(m.label || "").trim().slice(0, 80), duration: secs * 1000, endsAt: now + secs * 1000, left: null, by: a.name };
      } else if (!t) {
        return;
      } else if (m.action === "pause" && t.endsAt) {
        t = Object.assign({}, t, { left: Math.max(0, t.endsAt - now), endsAt: null });
      } else if (m.action === "resume" && t.left !== null && t.left !== undefined) {
        t = Object.assign({}, t, { endsAt: now + t.left, left: null });
      } else if (m.action === "add") {
        const ms = Math.round(Number(m.seconds)) * 1000;
        if (!finite(ms, -3600000, 3600000)) return;
        t = t.endsAt
          ? Object.assign({}, t, { endsAt: Math.max(now, t.endsAt + ms), duration: Math.max(0, t.duration + ms) })
          : Object.assign({}, t, { left: Math.max(0, t.left + ms), duration: Math.max(0, t.duration + ms) });
      } else if (m.action === "stop") {
        t = null;
      } else {
        return;
      }
      s.timer = t;
      this.broadcast({ type: "timer", timer: t, now: now });
      this.markDirty();
      return;
    }

    if (m.type === "voting") {
      const s = this.session();
      if (m.action === "start") {
        const dots = Math.round(Number(m.dots));
        if (!finite(dots, 1, MAX_DOTS)) return;
        s.voting = { open: true, dots: dots, round: ((s.voting && s.voting.round) || 0) + 1, by: a.name };
        s.votes = {};
      } else if (m.action === "end" && s.voting) {
        s.voting = Object.assign({}, s.voting, { open: false });
      } else if (m.action === "clear") {
        s.voting = null;
        s.votes = {};
      } else {
        return;
      }
      this.sendVotes();
      this.markDirty();
      return;
    }

    if (m.type === "app") {
      const s = m.appState || {};
      const next = {
        viewBackgroundColor: typeof s.viewBackgroundColor === "string" ? s.viewBackgroundColor.slice(0, 40) : this.appState.viewBackgroundColor,
        gridModeEnabled: !!s.gridModeEnabled,
      };
      this.appState = Object.assign({}, this.appState, next);
      this.broadcast({ type: "app", appState: next }, ws);
      this.markDirty();
      return;
    }

    const els = Array.isArray(m.elements) ? m.elements.slice(0, 20000) : [];
    const accepted = [];
    const rejected = [];
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (!el || typeof el !== "object" || typeof el.id !== "string" || el.id.length > 100 || typeof el.version !== "number") continue;
      const cur = this.scene.get(el.id);
      if (!cur || el.version > cur.version || (el.version === cur.version && (el.versionNonce || 0) < (cur.versionNonce || 0))) {
        this.scene.set(el.id, el);
        accepted.push(el);
      } else if (cur.version !== el.version || cur.versionNonce !== el.versionNonce) {
        rejected.push(cur);
      }
    }
    if (accepted.length) {
      this.broadcast({ type: "update", elements: accepted }, ws);
      this.markDirty();
    }
    // Send the winning copy back so the sender ends up the same as everyone else.
    if (rejected.length) ws.send(JSON.stringify({ type: "update", elements: rejected }));
  }

  async webSocketClose(ws) {
    await this.left(ws);
  }

  async webSocketError(ws) {
    await this.left(ws);
  }

  async left(ws) {
    const a = ws.deserializeAttachment();
    try { ws.close(1000, "bye"); } catch (e) { /* already closed */ }
    if (a) this.broadcast({ type: "leave", id: a.id }, ws);
    if (a && a.leading) this.broadcast({ type: "lead", leader: null, view: null }, ws);
    const open = this.ctx.getWebSockets().filter(function (w) { return w !== ws && w.readyState === 1; });
    if (!open.length && this.dirty) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      await this.flush();
    }
  }

  markDirty() {
    this.dirty = true;
    if (this.flushTimer) return;
    const self = this;
    this.flushTimer = setTimeout(function () {
      self.flushTimer = null;
      self.flush();
    }, FLUSH_DELAY_MS);
  }

  async quotaProblem(extra) {
    const now = Date.now();
    if (!this.q || now - this.q.at > 30000) {
      const u = await usage(this.env, this.owner);
      this.q = { at: now, used: u.used, dbSize: u.dbSize, base: this.storedSize };
    }
    const est = { used: this.q.used + (this.storedSize - this.q.base), dbSize: Math.max(this.dbSize, this.q.dbSize) };
    return quotaReason(this.env, this.owner, est, extra);
  }

  async flush() {
    if (!this.dirty || !this.scene) return;
    this.dirty = false;
    const cutoff = Date.now() - KEEP_DELETED_MS;
    const list = [];
    const scene = this.scene;
    this.sceneList().forEach(function (el) {
      // Deleted elements are kept for a day so late joiners learn about the delete.
      if (el.isDeleted && (el.updated || 0) < cutoff) scene.delete(el.id);
      else list.push(el);
    });
    const elements = JSON.stringify(list);
    const appState = JSON.stringify(this.appState || {});
    const size = elements.length + appState.length;
    try {
      let problem = elements.length > MAX_SCENE_BYTES ? "too_large" : null;
      if (!problem && size > this.storedSize) problem = await this.quotaProblem(size - this.storedSize);
      if (problem) {
        this.dirty = true;
        this.tellWriters({ type: "error", error: problem });
        return;
      }
      await this.autoSnapshot(list);
      const res = await this.env.DB.prepare(
        "UPDATE boards SET elements = ?, app_state = ?, version = version + 1, updated_at = ? WHERE id = ?"
      ).bind(elements, appState, nowIso(), this.boardId).run();
      this.storedSize = size;
      this.savedCount = liveCount(list);
      if (res.meta && res.meta.size_after) this.dbSize = Number(res.meta.size_after);
      this.broadcast({ type: "saved" });
    } catch (e) {
      this.markDirty(); // try again shortly
    }
  }
}

// Everything that isn't the agent endpoint or the OAuth machinery: the app itself.
const appHandler = {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) return await handleApi(request, env, url);
      if (url.pathname === "/authorize") return await handleAuthorize(request, env);
    } catch (e) {
      return json({ error: e.message || "server_error" }, e.status || 500);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method_not_allowed" }, 405);
    if (url.pathname === "/app.js") return text(APP_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/shapes.js") return text(SHAPES_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/shapes-data.js") return text(SHAPES_DATA_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/stickies.js") return text(STICKIES_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/storming.js") return text(STORMING_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/session.js") return text(SESSION_JS, "text/javascript; charset=utf-8");
    if (url.pathname === "/styles.css") return text(STYLES_CSS, "text/css; charset=utf-8");
    return text(INDEX_HTML, "text/html; charset=utf-8");
  },
};

// The OAuth library sits in front: it serves /mcp to agents with a valid token,
// the OAuth endpoints (/oauth/*, /.well-known/*), and passes the rest to the app.
// /mcp, /oauth/* and /.well-known/* are excluded from Cloudflare Access so agents
// can reach them; /authorize and everything else stays behind Access.
let provider = null;

function getProvider(env) {
  if (provider) return provider;
  const origin = String(env.PUBLIC_URL || "https://whiteboard.orangecastle.net").replace(/\/+$/, "");
  provider = new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: mcpApi,
    defaultHandler: appHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: SCOPES,
    resourceMetadata: {
      resource: origin + "/mcp",
      authorization_servers: [origin],
      resource_name: "Whiteboard",
    },
    clientIdMetadataDocumentEnabled: true,
  });
  return provider;
}

export default {
  fetch: function (request, env, ctx) {
    return getProvider(env).fetch(request, env, ctx);
  },
};
