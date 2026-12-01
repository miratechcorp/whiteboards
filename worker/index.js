// Whiteboard API and static file server (Cloudflare Worker).
// No template literals are used anywhere in this project, on purpose:
// the deploy step embeds these files as raw strings.
import INDEX_HTML from "./index.txt";
import APP_JS from "./app.txt";
import STYLES_CSS from "./styles.txt";
import SHAPES_JS from "./shapes.txt";
import { DurableObject } from "cloudflare:workers";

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
      const u = await usage(env, me);
      if (!isExempt(env, me) && u.boards >= MAX_BOARDS_PER_USER) {
        return json({ error: "board_limit", limit: MAX_BOARDS_PER_USER }, 403);
      }
      const full = quotaError(env, me, u, 0);
      if (full) return full;
      const id = crypto.randomUUID();
      const t = nowIso();
      const name = cleanName(body.name);
      await env.DB.prepare(
        "INSERT INTO boards (id, owner, name, elements, app_state, thumbnail, version, created_at, updated_at) VALUES (?, ?, ?, '[]', '{}', NULL, 0, ?, ?)"
      ).bind(id, me, name, t, t).run();
      return json({ board: { id: id, name: name, created_at: t, updated_at: t } }, 201);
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

  async fetch(request) {
    const url = new URL(request.url);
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
      server.send(JSON.stringify({ type: "init", elements: this.sceneList(), appState: this.appState, you: peerInfo(att), role: role, peers: peers }));
      this.broadcast({ type: "join", peer: peerInfo(att) }, server);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (url.pathname === "/member" && request.method === "POST") {
      const body = await request.json();
      this.ctx.getWebSockets(String(body.email || "")).forEach(function (ws) {
        try {
          if (!body.role) {
            ws.send(JSON.stringify({ type: "removed" }));
            ws.close(4003, "removed");
            return;
          }
          const a = ws.deserializeAttachment();
          a.role = body.role === "write" ? "write" : "read";
          ws.serializeAttachment(a);
          ws.send(JSON.stringify({ type: "role", role: a.role }));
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
    if (m.type !== "update" && m.type !== "app") return;
    if (a.role !== "write") {
      ws.send(JSON.stringify({ type: "error", error: "read_only" }));
      return;
    }
    if (!(await this.load(a.board))) return;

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
      const res = await this.env.DB.prepare(
        "UPDATE boards SET elements = ?, app_state = ?, version = version + 1, updated_at = ? WHERE id = ?"
      ).bind(elements, appState, nowIso(), this.boardId).run();
      this.storedSize = size;
      if (res.meta && res.meta.size_after) this.dbSize = Number(res.meta.size_after);
      this.broadcast({ type: "saved" });
    } catch (e) {
      this.markDirty(); // try again shortly
    }
  }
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
