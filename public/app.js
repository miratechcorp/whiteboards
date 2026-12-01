// Whiteboard front end. Plain ES modules, no build step.
// No template literals on purpose (see worker/index.js).
import React from "react";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  MainMenu,
  Sidebar,
  convertToExcalidrawElements,
  getSceneVersion,
  exportToBlob,
  CaptureUpdateAction,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import { ShapesPanel, insertShape, draggedItem, DRAG_TYPE } from "./shapes.js";
import { SessionPanel, TimerChip, FollowBar, VoteLayer, NewBoardDialog, viewOf, scrollFor } from "./session.js";

const h = React.createElement;
const useState = React.useState;
const useEffect = React.useEffect;
const useRef = React.useRef;

const NOTE_COLORS = [
  ["#ffec99", "Yellow note"],
  ["#ffc9c9", "Pink note"],
  ["#b2f2bb", "Green note"],
  ["#a5d8ff", "Blue note"],
  ["#d0bfff", "Purple note"],
];

// ---------- helpers ----------

class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || ("HTTP " + status));
    this.status = status;
    this.body = body || {};
  }
}

async function api(method, path, body, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      redirect: "manual",
      keepalive: !!(opts && opts.keepalive),
    });
  } catch (e) {
    throw new ApiError(0, { error: "network" });
  }
  if (res.type === "opaqueredirect" || res.status === 401) {
    throw new ApiError(401, { error: "signed_out" });
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

function navigate(to) {
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function getTheme() {
  return localStorage.getItem("wb.theme") === "dark" ? "dark" : "light";
}

function applyTheme(theme) {
  document.body.classList.toggle("dark", theme === "dark");
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 86400 * 7) return Math.floor(s / 86400) + " d ago";
  return new Date(iso).toLocaleDateString();
}

function readJsonStore(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; }
}

function writeJsonStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full: ignore */ }
}

function blobToDataURL(blob) {
  return new Promise(function (resolve, reject) {
    const fr = new FileReader();
    fr.onload = function () { resolve(fr.result); };
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

async function makeThumb(elements, appState, files) {
  if (!elements.length) return "";
  const blob = await exportToBlob({
    elements: elements,
    appState: {
      exportBackground: true,
      viewBackgroundColor: appState.viewBackgroundColor || "#ffffff",
      exportWithDarkMode: false,
    },
    files: files,
    mimeType: "image/jpeg",
    quality: 0.75,
    maxWidthOrHeight: 480,
  });
  return blobToDataURL(blob);
}

function ErrorBox(props) {
  const signedOut = props.error && props.error.status === 401;
  return h("div", { className: "error-box" },
    h("p", null, signedOut ? "Your sign-in has expired." : (props.message || "Something went wrong.")),
    h("button", { className: "btn primary", onClick: function () { location.reload(); } },
      signedOut ? "Sign in again" : "Try again")
  );
}

function mb(n) {
  return (Math.max(0, n) / 1000000).toFixed(1) + " MB";
}

// ---------- board list ----------

function roleText(role) {
  return role === "write" ? "can edit" : "can view";
}

function BoardCard(props) {
  const b = props.board;
  return h("div", { className: "card", onClick: function () { navigate("/b/" + b.id); } },
    h("div", { className: "thumb" },
      b.thumbnail ? h("img", { src: b.thumbnail, alt: "" }) : h("span", { className: "empty" }, "Empty board")),
    h("div", { className: "card-body" },
      h("div", { className: "card-name" },
        h("b", { title: b.name }, b.name),
        h("span", { title: b.owner || "" }, (b.owner ? b.owner + " · " + roleText(b.role) + " · " : "") + "Edited " + timeAgo(b.updated_at))),
      props.actions
    )
  );
}

function Home() {
  const [boards, setBoards] = useState(null);
  const [shared, setShared] = useState([]);
  const [invites, setInvites] = useState([]);
  const [error, setError] = useState(null);
  const [me, setMe] = useState("");
  const [quota, setQuota] = useState(null);
  const [agents, setAgents] = useState([]);
  const [copied, setCopied] = useState(false);
  const [picking, setPicking] = useState(false);
  const mcpUrl = location.origin + "/mcp";

  function loadAgents() {
    api("GET", "/api/agents").then(function (d) { setAgents(d.agents || []); }).catch(function () {});
  }

  function load() {
    api("GET", "/api/boards").then(function (d) {
      setBoards(d.boards);
      setShared(d.shared || []);
    }).catch(setError);
    api("GET", "/api/invites").then(function (d) { setInvites(d.invites || []); }).catch(function () {});
  }

  useEffect(function () {
    document.title = "Whiteboard";
    applyTheme(getTheme());
    load();
    api("GET", "/api/me").then(function (d) { setMe(d.email); if (d.limit) setQuota(d); }).catch(function () {});
    loadAgents();
  }, []);

  async function disconnect(a) {
    if (!confirm("Disconnect “" + a.name + "”? It will stop working on your boards straight away.")) return;
    try { await api("DELETE", "/api/agents/" + encodeURIComponent(a.id)); } catch (e) { alert("That didn’t work. Try again."); }
    loadAgents();
  }

  function copyMcp() {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(mcpUrl).then(function () {
      setCopied(true);
      setTimeout(function () { setCopied(false); }, 1500);
    }).catch(function () {});
  }

  async function createBoard(choice) {
    const t = choice && choice.id !== "blank" ? choice : null;
    try {
      const d = await api("POST", "/api/boards", t ? { name: t.name, template: t.id } : { name: "Untitled board" });
      navigate("/b/" + d.board.id);
    } catch (e) {
      if (e.message === "board_limit") alert("You can have up to " + e.body.limit + " boards. Delete one to make room for a new one.");
      else if (e.message === "storage_full") alert("The whiteboard is out of space right now, so new boards can’t be made. Please try again later.");
      else if (e.message === "quota") alert("You’ve used all your storage. Delete a board or remove large images to make room.");
      else setError(e);
    }
  }

  async function rename(b, ev) {
    ev.stopPropagation();
    const name = prompt("Rename board", b.name);
    if (name === null) return;
    try { await api("PATCH", "/api/boards/" + b.id, { name: name }); load(); } catch (e) { setError(e); }
  }

  async function remove(b, ev) {
    ev.stopPropagation();
    if (!confirm("Delete “" + b.name + "”? This can’t be undone, and everyone you shared it with loses it too.")) return;
    try { await api("DELETE", "/api/boards/" + b.id); load(); } catch (e) { setError(e); }
  }

  async function leave(b, ev) {
    ev.stopPropagation();
    if (!confirm("Leave “" + b.name + "”? You’ll need a new invite from " + b.owner + " to get back in.")) return;
    try { await api("DELETE", "/api/boards/" + b.id + "/members/" + encodeURIComponent(me)); load(); } catch (e) { setError(e); }
  }

  async function answer(inv, accept) {
    try {
      await api("POST", "/api/invites/" + inv.id + "/" + (accept ? "accept" : "decline"));
      if (accept) navigate("/b/" + inv.id);
      else load();
    } catch (e) {
      alert("That invite is no longer there. It may have been withdrawn.");
      load();
    }
  }

  function toggleTheme() {
    const next = getTheme() === "dark" ? "light" : "dark";
    localStorage.setItem("wb.theme", next);
    applyTheme(next);
  }

  if (error) return h(ErrorBox, { error: error, message: "Couldn’t load your boards." });

  return h("div", { className: "home" },
    h("div", { className: "home-head" },
      h("h1", null, "Boards"),
      me ? h("span", { className: "who" }, me) : null,
      quota ? h("span", { className: "who", title: "Storage used by your boards and images" },
        mb(quota.used) + " of " + mb(quota.limit) + " used") : null,
      h("button", { className: "btn", onClick: toggleTheme, title: "Light or dark" }, "◐"),
      h("button", { className: "btn primary", onClick: function () { setPicking(true); } }, "+ New board")
    ),
    picking ? h(NewBoardDialog, { api: api, onClose: function () { setPicking(false); }, onCreate: createBoard }) : null,
    invites.length ? h("div", { className: "invites" },
      h("h2", null, "Invitations"),
      invites.map(function (inv) {
        return h("div", { key: inv.id, className: "invite" },
          h("span", null, h("b", null, inv.owner), " invited you to " + (inv.role === "write" ? "edit" : "view") + " “" + inv.name + "”"),
          h("button", { className: "btn primary", onClick: function () { answer(inv, true); } }, "Accept"),
          h("button", { className: "btn", onClick: function () { answer(inv, false); } }, "Decline"));
      })
    ) : null,
    boards === null
      ? h("div", { className: "empty-state" }, "Loading…")
      : boards.length === 0
        ? h("div", { className: "empty-state" },
            h("p", null, "No boards yet."),
            h("button", { className: "btn primary", onClick: function () { setPicking(true); } }, "Create your first board"))
        : h("div", { className: "grid" }, boards.map(function (b) {
            return h(BoardCard, {
              key: b.id, board: b,
              actions: [
                h("button", { key: "r", className: "icon-btn", title: "Rename", onClick: function (ev) { rename(b, ev); } }, "Rename"),
                h("button", { key: "d", className: "icon-btn", title: "Delete", onClick: function (ev) { remove(b, ev); } }, "Delete"),
              ],
            });
          })),
    shared.length ? h("div", { className: "shared" },
      h("h2", null, "Shared with you"),
      h("div", { className: "grid" }, shared.map(function (b) {
        return h(BoardCard, {
          key: b.id, board: b,
          actions: h("button", { className: "icon-btn", title: "Leave this board", onClick: function (ev) { leave(b, ev); } }, "Leave"),
        });
      }))
    ) : null,
    h("div", { className: "agents" },
      h("h2", null, "AI agents"),
      h("p", null, "Let an AI agent such as Claude read and draw on your boards. It works as you, so it can change only the boards you can edit. Add this address as a custom connector:"),
      h("div", { className: "agent-url" },
        h("code", null, mcpUrl),
        h("button", { className: "btn", onClick: copyMcp }, copied ? "Copied" : "Copy")),
      agents.length ? h("div", { className: "agent-list" }, agents.map(function (a) {
        return h("div", { key: a.id, className: "invite" },
          h("span", null, h("b", null, a.name), a.domain ? " (" + a.domain + ")" : "",
            a.created ? " · connected " + new Date(a.created * 1000).toLocaleDateString() : ""),
          h("button", { className: "btn", onClick: function () { disconnect(a); } }, "Disconnect"));
      })) : null
    )
  );
}

// ---------- sharing ----------

function ShareDialog(props) {
  const id = props.id;
  const [members, setMembers] = useState(null);
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState("write");
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [invited, setInvited] = useState([]);
  const link = location.origin + "/b/" + id;

  useEffect(function () {
    api("GET", "/api/boards/" + id + "/members").then(function (d) { setMembers(d.members); })
      .catch(function () { setMsg("Couldn’t load the people on this board."); });
  }, [id]);

  function problem(e) {
    if (e.message === "bad_email") return "“" + e.body.email + "” doesn’t look like an email address.";
    if (e.message === "self") return "That’s the board owner’s own address.";
    if (e.message === "member_limit") return "A board can have up to " + e.body.limit + " people.";
    if (e.status === 401) return "Your sign-in expired. Reload the page to sign in again.";
    return "That didn’t work. Try again.";
  }

  async function invite(ev) {
    ev.preventDefault();
    const list = emails.split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!list.length) return;
    setBusy(true);
    setMsg(null);
    try {
      const d = await api("POST", "/api/boards/" + id + "/members", { emails: list, role: role });
      setMembers(d.members);
      setEmails("");
      setInvited(list);
    } catch (e) {
      setMsg(problem(e));
    } finally {
      setBusy(false);
    }
  }

  async function change(m, r) {
    try {
      const d = await api("PATCH", "/api/boards/" + id + "/members/" + encodeURIComponent(m.email), { role: r });
      setMembers(d.members);
    } catch (e) { setMsg(problem(e)); }
  }

  async function remove(m) {
    if (!confirm("Remove " + m.email + " from this board? They lose access straight away.")) return;
    try {
      const d = await api("DELETE", "/api/boards/" + id + "/members/" + encodeURIComponent(m.email));
      setMembers(d.members);
    } catch (e) { setMsg(problem(e)); }
  }

  function copy() {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(function () { setMsg("Link copied."); }, function () { prompt("Copy this link", link); });
    } else {
      prompt("Copy this link", link);
    }
  }

  const mailto = invited.length
    ? "mailto:" + invited.join(",") + "?subject=" + encodeURIComponent("Join my whiteboard: " + props.name) +
      "&body=" + encodeURIComponent("I’ve invited you to “" + props.name + "”. Open this link and sign in with this email address to accept:\n\n" + link)
    : null;

  return h("div", { className: "modal-back", onMouseDown: function (ev) { if (ev.target === ev.currentTarget) props.onClose(); } },
    h("div", { className: "modal", role: "dialog", "aria-label": "Share board" },
      h("div", { className: "modal-head" },
        h("h2", null, "Share “" + props.name + "”"),
        h("button", { className: "icon-btn", onClick: props.onClose }, "Close")),
      h("form", { className: "invite-row", onSubmit: invite },
        h("input", {
          type: "text", value: emails, autoFocus: true, placeholder: "Email addresses, separated by commas",
          onChange: function (ev) { setEmails(ev.target.value); },
        }),
        h("select", { value: role, onChange: function (ev) { setRole(ev.target.value); } },
          h("option", { value: "write" }, "Can edit"),
          h("option", { value: "read" }, "Can view")),
        h("button", { className: "btn primary", disabled: busy || !emails.trim() }, "Invite")),
      h("p", { className: "hint" }, "Invited people see the invite on their boards page when they sign in with that email, or when they open the board link."),
      mailto ? h("p", { className: "hint ok" }, "Invited. ", h("a", { href: mailto }, "Email them the link"), " from your own mail app.") : null,
      msg ? h("p", { className: "hint msg" }, msg) : null,
      h("div", { className: "members" },
        members === null ? h("p", { className: "hint" }, "Loading…")
          : members.length === 0 ? h("p", { className: "hint" }, "Only you can see this board so far.")
          : members.map(function (m) {
              return h("div", { key: m.email, className: "member" },
                h("span", { className: "member-email", title: m.email }, m.email),
                m.status === "pending" ? h("span", { className: "tag" }, "Invited") : null,
                h("select", { value: m.role, onChange: function (ev) { change(m, ev.target.value); } },
                  h("option", { value: "write" }, "Can edit"),
                  h("option", { value: "read" }, "Can view")),
                h("button", { className: "icon-btn", onClick: function () { remove(m); } }, "Remove"));
            })),
      h("div", { className: "modal-foot" },
        h("button", { className: "btn", onClick: copy }, "Copy board link"))
    )
  );
}

function InvitePrompt(props) {
  const inv = props.invite;
  const [busy, setBusy] = useState(false);
  async function answer(accept) {
    setBusy(true);
    try {
      await api("POST", "/api/invites/" + inv.id + "/" + (accept ? "accept" : "decline"));
      if (accept) props.onAccepted(); else navigate("/");
    } catch (e) {
      setBusy(false);
      alert("That invite is no longer there. It may have been withdrawn.");
    }
  }
  return h("div", { className: "error-box invite-box" },
    h("p", null, h("b", null, inv.owner), " invited you to " + (inv.role === "write" ? "edit" : "view") + " “" + inv.name + "”."),
    h("div", { className: "row" },
      h("button", { className: "btn primary", disabled: busy, onClick: function () { answer(true); } }, "Accept"),
      h("button", { className: "btn", disabled: busy, onClick: function () { answer(false); } }, "Decline"))
  );
}

// ---------- board editor ----------

const STATUS_TEXT = {
  connecting: "Connecting…",
  offline: "Offline, changes kept on this device",
  saving: "Saving…",
  saved: "Saved",
  signed_out: "Signed out",
  too_large: "Board too large to save",
  quota: "Out of storage",
  storage_full: "Server out of space",
  removed: "Access removed",
  deleted: "Board deleted",
};
const BAD_STATUS = ["offline", "signed_out", "too_large", "quota", "storage_full", "removed", "deleted"];

function verKey(e) {
  return e.version + "." + e.versionNonce;
}

function byIndex(a, b) {
  const x = a.index, y = b.index;
  if (x && y) return x < y ? -1 : (x > y ? 1 : 0);
  if (x) return -1;
  if (y) return 1;
  return 0;
}

// Adds elements from "extra" that are newer than the ones in "base".
function mergeByVersion(base, extra) {
  const map = new Map();
  base.forEach(function (e) { map.set(e.id, e); });
  let changed = false;
  extra.forEach(function (e) {
    if (!e || !e.id) return;
    const cur = map.get(e.id);
    if (!cur || e.version > cur.version) { map.set(e.id, e); changed = true; }
  });
  return { elements: Array.from(map.values()).sort(byIndex), changed: changed };
}

function BoardPage(props) {
  const id = props.id;
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(null);
  const [invite, setInvite] = useState(null);
  const [status, setStatusState] = useState("connecting");
  const [banner, setBanner] = useState(null);
  const [role, setRoleState] = useState("read");
  const [people, setPeople] = useState([]);
  const [sharing, setSharing] = useState(false);
  const [sess, setSess] = useState({ leader: null, view: null, timer: null, votes: null, offset: 0 });
  const [panel, setPanel] = useState(null);
  const [follow, setFollow] = useState({ following: false, leading: false });
  const [restoredAt, setRestoredAt] = useState(0);
  const [shapesDocked, setShapesDocked] = useState(localStorage.getItem("wb.shapesDocked") === "1");
  function setDockedShapes(v) {
    setShapesDocked(v);
    localStorage.setItem("wb.shapesDocked", v ? "1" : "0");
  }
  const exRef = useRef(null);
  const statusRef = useRef("connecting");
  const st = useRef({
    ws: null, gotInit: false, closed: false, retries: 0, retryTimer: null, pingTimer: null,
    known: new Map(), knownApp: null, sendTimer: null, pending: false, lastV: -1,
    pointerTimer: null, nextPointer: null, collab: new Map(), collabFrame: null, role: "read",
    savedFiles: new Set(), uploading: new Set(), failedFiles: new Set(), fetching: new Set(),
    thumbDirty: false, backupTimer: null, viewTimer: null, theme: getTheme(), lastError: null,
    myId: null, leading: false, following: false, leaderView: null, applied: null, sentView: null, viewSendTimer: null,
  });

  function setStatus(s) {
    if (statusRef.current === s) return;
    statusRef.current = s;
    setStatusState(s);
  }

  function setRole(r) {
    st.current.role = r;
    setRoleState(r);
  }

  // ----- session: facilitator, timer, votes -----

  function patchSess(p) {
    setSess(function (cur) { return Object.assign({}, cur, p); });
  }

  function setFollowing(on) {
    const s = st.current;
    s.following = on;
    setFollow({ following: on, leading: s.leading });
    if (on && s.leaderView) showView(s.leaderView);
  }

  function showView(view) {
    const ex = exRef.current;
    if (!ex || !view) return;
    const next = scrollFor(ex.getAppState(), view);
    st.current.applied = next;
    ex.updateScene({ appState: next, captureUpdate: CaptureUpdateAction.NEVER });
  }

  function onLead(leader, view) {
    const s = st.current;
    s.leading = !!(leader && leader.id === s.myId);
    s.leaderView = leader && !s.leading ? view : null;
    s.following = !!(leader && !s.leading);
    s.sentView = null;
    setFollow({ following: s.following, leading: s.leading });
    patchSess({ leader: leader, view: view });
    if (s.following && view) showView(view);
  }

  function wsSend(msg) {
    const s = st.current;
    if (!s.ws || s.ws.readyState !== 1 || !s.gotInit) return false;
    s.ws.send(JSON.stringify(msg));
    return true;
  }

  function lead(on) {
    const ex = exRef.current;
    if (!ex) return;
    wsSend({ type: "lead", on: on, view: on ? viewOf(ex.getAppState()) : null });
  }

  function sendView(appState) {
    const s = st.current;
    const v = viewOf(appState);
    const last = s.sentView;
    if (last && Math.abs(last.x - v.x) < 1 && Math.abs(last.y - v.y) < 1 && Math.abs(last.w - v.w) < 1 && Math.abs(last.h - v.h) < 1) return;
    s.nextView = v;
    if (s.viewSendTimer) return;
    s.viewSendTimer = setTimeout(function () {
      s.viewSendTimer = null;
      if (!s.leading || !s.nextView) return;
      if (wsSend({ type: "view", view: s.nextView })) s.sentView = s.nextView;
    }, 120);
  }

  function vote(elId, delta) {
    wsSend({ type: "vote", id: elId, delta: delta });
  }

  const backupKey = "wb.backup." + id;
  const viewKey = "wb.view." + id;

  function loadBoard() {
    setInvite(null);
    api("GET", "/api/boards/" + id).then(function (d) {
      const b = d.board;
      const s = st.current;
      b.files.forEach(function (f) { s.savedFiles.add(f.id); });
      if (b.role !== "read") {
        // Changes made here that never reached the server last time.
        const backup = readJsonStore(backupKey);
        if (backup && Array.isArray(backup.elements)) {
          const merged = mergeByVersion(b.elements, backup.elements);
          if (merged.changed) { b.elements = merged.elements; b.restored = true; }
          else localStorage.removeItem(backupKey);
        }
      }
      setRole(b.role === "read" ? "read" : "write");
      document.title = b.name + " · Whiteboard";
      setBoard(b);
      if (b.restored) setBanner({ text: "Restored changes that hadn’t been saved last time." });
    }).catch(function (e) {
      if (e.message === "invite_pending") setInvite(e.body.invite);
      else setError(e);
    });
  }

  useEffect(function () {
    applyTheme(getTheme());
    loadBoard();
  }, [id]);

  // ----- live connection -----

  function connect() {
    const s = st.current;
    if (s.closed || s.ws) return;
    if (statusRef.current !== "offline") setStatus("connecting");
    let ws;
    try {
      ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/boards/" + id + "/ws");
    } catch (e) {
      retry();
      return;
    }
    s.ws = ws;
    s.gotInit = false;
    ws.onopen = function () {
      clearInterval(s.pingTimer);
      s.pingTimer = setInterval(function () { if (ws.readyState === 1) ws.send("ping"); }, 25000);
    };
    ws.onmessage = function (ev) {
      if (ev.data === "pong") return;
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      onServer(m);
    };
    ws.onclose = function (ev) {
      clearInterval(s.pingTimer);
      if (s.ws !== ws) return;
      s.ws = null;
      s.gotInit = false;
      s.collab = new Map();
      renderCollab(true);
      s.leading = false;
      s.following = false;
      setFollow({ following: false, leading: false });
      patchSess({ leader: null, view: null });
      if (s.closed) return;
      if (ev.code === 4003) { endSession("removed"); return; }
      if (ev.code === 4004) { endSession("deleted"); return; }
      setStatus("offline");
      retry();
    };
  }

  function retry() {
    const s = st.current;
    s.retries++;
    clearTimeout(s.retryTimer);
    const wait = [1000, 2000, 4000, 8000, 15000][Math.min(s.retries - 1, 4)];
    s.retryTimer = setTimeout(function () {
      if (s.closed) return;
      if (s.retries < 3) { connect(); return; }
      // Several failures in a row: check whether the sign-in expired.
      api("GET", "/api/me").then(connect, function (e) {
        if (e.status === 401) {
          setStatus("signed_out");
          setBanner({ text: "Your sign-in expired. Your changes are kept on this device until you sign in again.", action: "Sign in again" });
        } else {
          connect();
        }
      });
    }, wait);
  }

  function endSession(kind) {
    const s = st.current;
    s.closed = true;
    if (s.ws) { try { s.ws.close(); } catch (e) { /* ignore */ } }
    setRole("read");
    setStatus(kind);
    setBanner({
      text: kind === "removed" ? "Your access to this board was removed." : "This board was deleted by its owner.",
      action: "All boards", go: "/",
    });
  }

  function onServer(m) {
    const s = st.current;
    const ex = exRef.current;
    if (!ex) return;
    if (m.type === "init") {
      s.retries = 0;
      s.known = new Map();
      m.elements.forEach(function (e) { s.known.set(e.id, verKey(e)); });
      applyRemote(m.elements);
      const app = m.appState || {};
      s.knownApp = { bg: app.viewBackgroundColor, grid: !!app.gridModeEnabled };
      if (app.viewBackgroundColor) {
        ex.updateScene({
          appState: { viewBackgroundColor: app.viewBackgroundColor, gridModeEnabled: !!app.gridModeEnabled },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      if (m.role === "read" || m.role === "write") {
        if (m.role !== s.role && board) setRole(m.role);
      }
      s.collab = new Map();
      (m.peers || []).forEach(function (p) { s.collab.set(p.id, collaborator(p)); });
      renderCollab(true);
      s.gotInit = true;
      s.myId = m.you ? m.you.id : null;
      const se = m.session || {};
      patchSess({ timer: se.timer || null, votes: se.votes || null, offset: se.now ? se.now - Date.now() : 0 });
      onLead(se.leader || null, se.view || null);
      if (statusRef.current !== "signed_out") setStatus("saved");
      sendChanges();
      ensureFiles(ex.getSceneElements());
      return;
    }
    if (m.type === "update") {
      m.elements.forEach(function (e) { s.known.set(e.id, verKey(e)); });
      applyRemote(m.elements);
      ensureFiles(m.elements);
      scheduleSend();
      return;
    }
    if (m.type === "app") {
      s.knownApp = { bg: m.appState.viewBackgroundColor, grid: !!m.appState.gridModeEnabled };
      ex.updateScene({
        appState: { viewBackgroundColor: m.appState.viewBackgroundColor, gridModeEnabled: !!m.appState.gridModeEnabled },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      return;
    }
    if (m.type === "pointer") {
      const c = s.collab.get(m.id);
      if (!c) return;
      s.collab.set(m.id, Object.assign({}, c, { pointer: m.pointer, button: m.button }));
      renderCollab(false);
      return;
    }
    if (m.type === "join") {
      s.collab.set(m.peer.id, collaborator(m.peer));
      renderCollab(true);
      return;
    }
    if (m.type === "leave") {
      s.collab.delete(m.id);
      renderCollab(true);
      return;
    }
    if (m.type === "saved") {
      if (s.pending && !hasLocalChanges()) {
        s.pending = false;
        localStorage.removeItem(backupKey);
      }
      if (!s.pending && (statusRef.current === "saving" || BAD_STATUS.indexOf(statusRef.current) !== -1)) setStatus("saved");
      s.lastError = null;
      return;
    }
    if (m.type === "lead") { onLead(m.leader || null, m.view || null); return; }
    if (m.type === "view") {
      if (s.following) { s.leaderView = m.view; showView(m.view); }
      return;
    }
    if (m.type === "timer") { patchSess({ timer: m.timer || null, offset: m.now ? m.now - Date.now() : 0 }); return; }
    if (m.type === "votes") {
      patchSess({ votes: { voting: m.voting || null, counts: m.counts || {}, mine: m.mine || {}, left: m.left || 0 } });
      return;
    }
    if (m.type === "restored") {
      setRestoredAt(Date.now());
      setBanner({ text: "The board was restored to “" + m.label + "”. The version from just before is kept in History." });
      return;
    }
    if (m.type === "role") {
      if (m.role === "read" && s.leading) { s.leading = false; setFollow({ following: s.following, leading: false }); }
      setRole(m.role);
      setBanner({ text: m.role === "write" ? "You can now edit this board." : "The owner changed your access to view only." });
      return;
    }
    if (m.type === "removed") { endSession("removed"); return; }
    if (m.type === "deleted") { endSession("deleted"); return; }
    if (m.type === "error") {
      if (m.error === "read_only") { setRole("read"); return; }
      if (m.error === "editors_only") { setBanner({ text: "Only people who can edit this board can run the timer, voting or lead." }); return; }
      if (s.lastError === m.error) return;
      s.lastError = m.error;
      setStatus(m.error);
      setBanner({
        text: m.error === "quota" ? "The board owner is out of storage, so the latest changes can’t be saved. They stay on screen for now."
          : m.error === "storage_full" ? "The whiteboard is out of space right now, so the latest changes can’t be saved."
          : "This board is too large to save. Try removing big images or long pen drawings.",
      });
    }
  }

  function collaborator(p) {
    return { id: p.id, socketId: p.id, username: p.name + (p.role === "read" ? " (viewing)" : ""), color: { background: p.color, stroke: p.color } };
  }

  function renderCollab(peopleChanged) {
    const s = st.current;
    if (peopleChanged) {
      const names = [];
      s.collab.forEach(function (c) { names.push(c.username); });
      setPeople(names);
    }
    if (s.collabFrame) return;
    s.collabFrame = requestAnimationFrame(function () {
      s.collabFrame = null;
      const ex = exRef.current;
      if (ex) ex.updateScene({ collaborators: new Map(s.collab) });
    });
  }

  function applyRemote(remote) {
    const ex = exRef.current;
    if (!ex || !remote.length) return;
    const merged = reconcileElements(ex.getSceneElementsIncludingDeleted(), restoreElements(remote, null), ex.getAppState());
    ex.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
  }

  function hasLocalChanges() {
    const s = st.current;
    const ex = exRef.current;
    if (!ex) return false;
    return ex.getSceneElementsIncludingDeleted().some(function (e) { return s.known.get(e.id) !== verKey(e); });
  }

  function sendChanges() {
    const s = st.current;
    const ex = exRef.current;
    if (!ex || s.role === "read" || s.closed || !s.ws || s.ws.readyState !== 1 || !s.gotInit) return;
    const changed = ex.getSceneElementsIncludingDeleted().filter(function (e) { return s.known.get(e.id) !== verKey(e); });
    const a = ex.getAppState();
    if (s.knownApp && (a.viewBackgroundColor !== s.knownApp.bg || !!a.gridModeEnabled !== s.knownApp.grid)) {
      s.knownApp = { bg: a.viewBackgroundColor, grid: !!a.gridModeEnabled };
      s.ws.send(JSON.stringify({ type: "app", appState: { viewBackgroundColor: a.viewBackgroundColor, gridModeEnabled: !!a.gridModeEnabled } }));
      s.pending = true;
      setStatus("saving");
    }
    if (!changed.length) return;
    s.ws.send(JSON.stringify({ type: "update", elements: changed }));
    changed.forEach(function (e) { s.known.set(e.id, verKey(e)); });
    s.pending = true;
    s.thumbDirty = true;
    if (BAD_STATUS.indexOf(statusRef.current) === -1) setStatus("saving");
  }

  function scheduleSend() {
    const s = st.current;
    if (s.sendTimer) return;
    s.sendTimer = setTimeout(function () { s.sendTimer = null; sendChanges(); }, 80);
  }

  function scheduleBackup() {
    const s = st.current;
    clearTimeout(s.backupTimer);
    s.backupTimer = setTimeout(function () {
      const ex = exRef.current;
      if (ex && (s.pending || hasLocalChanges())) writeJsonStore(backupKey, { elements: ex.getSceneElementsIncludingDeleted() });
    }, 1000);
  }

  function onPointerUpdate(p) {
    const s = st.current;
    if (!p || !p.pointer) return;
    s.nextPointer = { x: p.pointer.x, y: p.pointer.y, tool: p.pointer.tool, button: p.button };
    if (s.pointerTimer) return;
    s.pointerTimer = setTimeout(function () {
      s.pointerTimer = null;
      const np = s.nextPointer;
      s.nextPointer = null;
      if (!np || !s.ws || s.ws.readyState !== 1 || !s.gotInit) return;
      s.ws.send(JSON.stringify({ type: "pointer", pointer: { x: np.x, y: np.y, tool: np.tool }, button: np.button }));
    }, 100);
  }

  // ----- images -----

  function uploadFile(f) {
    const s = st.current;
    s.uploading.add(f.id);
    api("PUT", "/api/boards/" + id + "/files/" + encodeURIComponent(f.id), {
      mimeType: f.mimeType, dataURL: f.dataURL, created: f.created,
    }).then(function () {
      s.savedFiles.add(f.id);
    }).catch(function (e) {
      if (e.message === "quota" || e.message === "storage_full") {
        s.failedFiles.add(f.id);
        setBanner({ text: e.message === "quota"
          ? "The board owner is out of storage, so that image wasn’t saved."
          : "The whiteboard is out of space right now, so that image wasn’t saved." });
      } else if (e.status === 413) {
        s.failedFiles.add(f.id);
        setBanner({ text: "That image is too big to save (about 1.4 MB at most). Others won’t see it." });
      }
    }).finally(function () {
      s.uploading.delete(f.id);
    });
  }

  function ensureFiles(elements) {
    const s = st.current;
    const ex = exRef.current;
    if (!ex) return;
    const have = ex.getFiles();
    elements.forEach(function (el) {
      if (el.type !== "image" || !el.fileId || el.isDeleted || have[el.fileId] || s.fetching.has(el.fileId)) return;
      fetchFile(el.fileId, 0);
    });
  }

  function fetchFile(fid, tries) {
    const s = st.current;
    s.fetching.add(fid);
    api("GET", "/api/boards/" + id + "/files/" + encodeURIComponent(fid)).then(function (d) {
      s.savedFiles.add(fid);
      s.fetching.delete(fid);
      const ex = exRef.current;
      if (ex) ex.addFiles([d.file]);
    }).catch(function (e) {
      // The person who added it may still be uploading it.
      if (e.status === 404 && tries < 8) setTimeout(function () { fetchFile(fid, tries + 1); }, 2000);
      else s.fetching.delete(fid);
    });
  }

  async function uploadThumb() {
    const s = st.current;
    const ex = exRef.current;
    if (!ex || s.role === "read" || s.closed || !s.thumbDirty) return;
    s.thumbDirty = false;
    try {
      const thumb = await makeThumb(ex.getSceneElements(), ex.getAppState(), ex.getFiles());
      await api("PUT", "/api/boards/" + id + "/thumbnail", { thumbnail: thumb });
    } catch (e) {
      s.thumbDirty = true;
    }
  }

  function onChange(elements, appState, files) {
    const s = st.current;
    if (appState.theme !== s.theme) {
      s.theme = appState.theme;
      localStorage.setItem("wb.theme", appState.theme);
      applyTheme(appState.theme);
    }
    if (s.following && s.applied) {
      const ap = s.applied;
      if (Math.abs(appState.scrollX - ap.scrollX) > 0.5 || Math.abs(appState.scrollY - ap.scrollY) > 0.5 || Math.abs(appState.zoom.value - ap.zoom.value) > 0.001) {
        // They moved the board themselves: stop following until they ask again.
        s.following = false;
        s.applied = null;
        setFollow({ following: false, leading: s.leading });
      }
    }
    if (s.leading) sendView(appState);
    clearTimeout(s.viewTimer);
    s.viewTimer = setTimeout(function () {
      writeJsonStore(viewKey, { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom.value });
    }, 400);
    if (s.role === "read" || s.closed) return;
    Object.keys(files).forEach(function (fid) {
      if (!s.savedFiles.has(fid) && !s.uploading.has(fid) && !s.failedFiles.has(fid) && !s.fetching.has(fid)) uploadFile(files[fid]);
    });
    const v = getSceneVersion(elements);
    const appChanged = s.knownApp && (appState.viewBackgroundColor !== s.knownApp.bg || !!appState.gridModeEnabled !== s.knownApp.grid);
    if (v !== s.lastV || appChanged) {
      s.lastV = v;
      scheduleSend();
      scheduleBackup();
    }
  }

  useEffect(function () {
    const s = st.current;
    function beforeUnload(ev) {
      if (s.role === "read" || s.closed) return;
      sendChanges();
      if (hasLocalChanges()) {
        ev.preventDefault();
        ev.returnValue = "";
      }
    }
    function hidden() {
      if (document.visibilityState === "hidden") { sendChanges(); uploadThumb(); }
    }
    const thumbTimer = setInterval(uploadThumb, 30000);
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", hidden);
    return function () {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", hidden);
      clearInterval(thumbTimer);
      s.closed = true;
      clearTimeout(s.retryTimer);
      clearTimeout(s.sendTimer);
      clearInterval(s.pingTimer);
      if (s.ws) { try { s.ws.close(); } catch (e) { /* ignore */ } }
    };
  }, [id]);

  async function goHome() {
    sendChanges();
    await uploadThumb();
    navigate("/");
  }

  async function renameBoard() {
    const name = prompt("Rename board", board.name);
    if (name === null) return;
    try {
      const r = await api("PATCH", "/api/boards/" + id, { name: name });
      setBoard(Object.assign({}, board, { name: r.name }));
      document.title = r.name + " · Whiteboard";
    } catch (e) {
      setBanner({ text: "Couldn’t rename the board." });
    }
  }

  function addNote(color) {
    const ex = exRef.current;
    if (!ex || st.current.role === "read") return;
    const a = ex.getAppState();
    const z = a.zoom.value;
    const size = 200;
    const cx = -a.scrollX + a.width / 2 / z;
    const cy = -a.scrollY + a.height / 2 / z;
    const jx = Math.round((Math.random() - 0.5) * 60);
    const jy = Math.round((Math.random() - 0.5) * 60);
    const els = convertToExcalidrawElements([{
      type: "rectangle",
      x: cx - size / 2 + jx,
      y: cy - size / 2 + jy,
      width: size,
      height: size,
      backgroundColor: color,
      fillStyle: "solid",
      strokeColor: "transparent",
      strokeWidth: 1,
      roughness: 0,
      roundness: { type: 3 },
      label: { text: "Note", fontSize: 20, strokeColor: "#1e1e1e" },
    }]);
    const sel = {};
    sel[els[0].id] = true;
    ex.updateScene({
      elements: ex.getSceneElementsIncludingDeleted().concat(els),
      appState: { selectedElementIds: sel },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }

  function toggleShapes() {
    const ex = exRef.current;
    if (ex) ex.toggleSidebar({ name: "shapes" });
  }

  function pickShape(item) {
    const ex = exRef.current;
    if (!ex || st.current.role === "read") return Promise.resolve();
    return insertShape(ex, item, null);
  }

  function isShapeDrag(ev) {
    return Array.prototype.indexOf.call(ev.dataTransfer.types || [], DRAG_TYPE) !== -1;
  }

  function onDragOver(ev) {
    if (!isShapeDrag(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = st.current.role === "read" ? "none" : "copy";
  }

  function onDrop(ev) {
    if (!isShapeDrag(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ex = exRef.current;
    const item = draggedItem(ev.dataTransfer);
    if (!ex || !item || st.current.role === "read") return;
    const a = ex.getAppState();
    const z = a.zoom.value;
    const point = { x: (ev.clientX - a.offsetLeft) / z - a.scrollX, y: (ev.clientY - a.offsetTop) / z - a.scrollY };
    insertShape(ex, item, point).catch(function () {
      setBanner({ text: "Couldn’t load that icon. Check your connection and try again." });
    });
  }

  if (invite) return h(InvitePrompt, { invite: invite, onAccepted: loadBoard });
  if (error) {
    return h(ErrorBox, {
      error: error,
      message: error.status === 404
        ? "That board doesn’t exist, or it hasn’t been shared with you. Ask its owner to invite the email you signed in with."
        : "Couldn’t open this board.",
    });
  }
  if (!board) return h("div", { className: "boot" }, "Opening board…");

  const view = readJsonStore(viewKey);
  const filesMap = {};
  board.files.forEach(function (f) { filesMap[f.id] = f; });
  const initialAppState = Object.assign({}, board.appState, { theme: getTheme() });
  delete initialAppState.session;
  if (view) {
    initialAppState.scrollX = view.scrollX;
    initialAppState.scrollY = view.scrollY;
    initialAppState.zoom = { value: view.zoom };
  }
  const canEdit = role !== "read";
  const isOwner = board.role === "owner";

  function topRight(isMobile) {
    const bad = BAD_STATUS.indexOf(status) !== -1;
    return h("div", { className: "wb-top" },
      h("span", { className: "wb-status" + (bad ? " bad" : "") }, STATUS_TEXT[status] || ""),
      people.length ? h("span", { className: "wb-people", title: "Also here: " + people.join(", ") },
        (people.length + 1) + " here") : null,
      h(TimerChip, { timer: sess.timer, offset: sess.offset, onClick: function () { setPanel("session"); } }),
      canEdit ? h("div", { className: "wb-notes", title: "Add a sticky note" },
        isMobile ? null : h("span", null, "Note"),
        (isMobile ? NOTE_COLORS.slice(0, 1) : NOTE_COLORS).map(function (c) {
          return h("button", {
            key: c[0], className: "note-dot", title: c[1], "aria-label": c[1],
            style: { background: c[0] }, onClick: function () { addNote(c[0]); },
          });
        })
      ) : h("span", { className: "wb-tag" }, "View only"),
      canEdit ? h("button", { className: "wb-home", onClick: toggleShapes, title: "Architecture shapes" }, "Shapes") : null,
      h("button", { className: "wb-home" + (panel ? " on" : ""), onClick: function () { setPanel(panel ? null : "session"); }, title: "Facilitate, timer, dot voting, history and export" }, "Session"),
      isOwner ? h("button", { className: "wb-home wb-share", onClick: function () { setSharing(true); }, title: "Invite people" }, "Share") : null,
      isMobile ? null : h("button", { className: "wb-home", onClick: goHome, title: "All boards" }, "Boards")
    );
  }

  return h("div", { className: "board", onDragOverCapture: onDragOver, onDropCapture: onDrop },
    h(Excalidraw, {
      initialData: {
        elements: board.elements,
        appState: initialAppState,
        files: filesMap,
        scrollToContent: !view,
      },
      excalidrawAPI: function (apiObj) {
        exRef.current = apiObj;
        if (apiObj) setTimeout(connect, 0);
      },
      onChange: onChange,
      onPointerUpdate: onPointerUpdate,
      isCollaborating: true,
      viewModeEnabled: !canEdit,
      name: board.name,
      renderTopRightUI: topRight,
      UIOptions: { canvasActions: { loadScene: canEdit, saveToActiveFile: false, clearCanvas: canEdit, changeViewBackgroundColor: canEdit } },
    },
      h(MainMenu, null,
        h(MainMenu.Item, { onSelect: goHome }, "All boards"),
        isOwner ? h(MainMenu.Item, { onSelect: function () { setSharing(true); } }, "Share board") : null,
        isOwner ? h(MainMenu.Item, { onSelect: renameBoard }, "Rename board") : null,
        h(MainMenu.Item, { onSelect: function () { setPanel("session"); } }, "Session: facilitate, timer, voting"),
        canEdit ? h(MainMenu.Item, { onSelect: function () { setPanel("history"); } }, "History and snapshots") : null,
        h(MainMenu.Item, { onSelect: function () { setPanel("export"); } }, "Export PNG, PDF or event list"),
        h(MainMenu.Separator, null),
        canEdit ? h(MainMenu.DefaultItems.LoadScene, null) : null,
        h(MainMenu.DefaultItems.Export, null),
        h(MainMenu.DefaultItems.SaveAsImage, null),
        h(MainMenu.DefaultItems.SearchMenu, null),
        h(MainMenu.DefaultItems.Help, null),
        canEdit ? h(MainMenu.DefaultItems.ClearCanvas, null) : null,
        h(MainMenu.Separator, null),
        h(MainMenu.DefaultItems.ToggleTheme, null),
        canEdit ? h(MainMenu.DefaultItems.ChangeCanvasBackground, null) : null
      ),
      h(Sidebar, { name: "shapes", docked: shapesDocked, onDock: setDockedShapes },
        h(Sidebar.Header, null, h("span", { className: "shapes-title" }, "Shapes")),
        h(ShapesPanel, { onPick: pickShape })
      )
    ),
    h(VoteLayer, { ex: exRef.current, votes: sess.votes, onVote: vote }),
    h(FollowBar, {
      leader: sess.leader, following: follow.following, leading: follow.leading,
      onFollow: function () { setFollowing(true); }, onUnfollow: function () { setFollowing(false); },
      onStopLeading: function () { lead(false); },
    }),
    panel ? h(SessionPanel, {
      tab: panel, ex: exRef.current, board: board, boardId: id, sess: sess, canEdit: canEdit, api: api,
      live: ["saved", "saving", "quota", "storage_full", "too_large"].indexOf(status) !== -1,
      leading: follow.leading, following: follow.following, restoredAt: restoredAt,
      send: wsSend, flush: sendChanges,
      onLead: function () { lead(true); }, onStopLeading: function () { lead(false); },
      onFollow: function () { setFollowing(true); }, onUnfollow: function () { setFollowing(false); },
      onRestored: function () {
        setRestoredAt(Date.now());
        const s = st.current;
        // Without a live connection the change can't arrive by itself.
        if (!s.ws || s.ws.readyState !== 1) location.reload();
      },
      onClose: function () { setPanel(null); },
    }) : null,
    sharing ? h(ShareDialog, { id: id, name: board.name, onClose: function () { setSharing(false); } }) : null,
    banner ? h("div", { className: "banner" },
      h("span", null, banner.text),
      banner.action
        ? h("button", { className: "btn", onClick: function () { if (banner.go) navigate(banner.go); else location.reload(); } }, banner.action)
        : h("button", { className: "btn", onClick: function () { setBanner(null); } }, "OK")
    ) : null
  );
}

// ---------- app shell ----------

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(function () {
    function onPop() { setPath(location.pathname); }
    window.addEventListener("popstate", onPop);
    return function () { window.removeEventListener("popstate", onPop); };
  }, []);
  const m = path.match(/^\/b\/([A-Za-z0-9-]+)/);
  if (m) return h(BoardPage, { key: m[1], id: m[1] });
  return h(Home, null);
}

applyTheme(getTheme());
createRoot(document.getElementById("root")).render(h(App, null));
