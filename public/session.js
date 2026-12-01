// Running a session on a board: follow the facilitator, a shared timer, dot voting,
// snapshots to restore, and export (PNG, PDF, and the event storming as Markdown or JSON).
// The board page (app.js) owns the live connection; this module draws the panel, the
// timer chip, the follow bar and the vote badges, and does the exports.
// No template literals on purpose (see worker/index.js).

import React from "react";
import { exportToBlob, exportToCanvas } from "@excalidraw/excalidraw";
import { stickyTypeOf } from "./stickies.js";
import { VOTE_TYPES, stormingModel, toMarkdown, toJson } from "./storming.js";

const h = React.createElement;
const useState = React.useState;
const useEffect = React.useEffect;

// ---------- small helpers ----------

export function clock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = (s < 10 ? "0" : "") + s;
  if (hrs) return hrs + ":" + (m < 10 ? "0" : "") + m + ":" + ss;
  return m + ":" + ss;
}

// Time left on the shared timer, using the server's clock.
export function timeLeft(timer, offset) {
  if (!timer) return 0;
  if (timer.endsAt) return Math.max(0, timer.endsAt - (Date.now() + (offset || 0)));
  return Math.max(0, timer.left || 0);
}

function fileName(name, ext) {
  const base = String(name || "board").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "board";
  return base + "." + ext;
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
}

function sinceText(iso) {
  const t = Date.parse(iso);
  if (!t) return "";
  const d = new Date(t);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return "Today " + time;
  return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + time;
}

// ---------- following the facilitator ----------

// The part of the board someone is looking at, in board coordinates.
export function viewOf(appState) {
  const z = appState.zoom.value;
  const w = appState.width / z;
  const hgt = appState.height / z;
  return { x: -appState.scrollX + w / 2, y: -appState.scrollY + hgt / 2, w: w, h: hgt };
}

// Scroll and zoom so this screen shows the same area (fitting it whole).
export function scrollFor(appState, view) {
  let z = Math.min(appState.width / view.w, appState.height / view.h);
  z = Math.max(0.1, Math.min(30, z));
  return {
    scrollX: -view.x + appState.width / 2 / z,
    scrollY: -view.y + appState.height / 2 / z,
    zoom: { value: z },
  };
}

export function FollowBar(props) {
  const leader = props.leader;
  if (props.leading) {
    return h("div", { className: "follow-bar leading" },
      h("span", null, "Everyone is following you"),
      h("button", { className: "linkish", onClick: props.onStopLeading }, "Stop"));
  }
  if (!leader) return null;
  if (props.following) {
    return h("div", { className: "follow-bar" },
      h("span", null, "Following " + leader.name),
      h("button", { className: "linkish", onClick: props.onUnfollow }, "Stop"));
  }
  return h("div", { className: "follow-bar idle" },
    h("span", null, leader.name + " is leading"),
    h("button", { className: "linkish", onClick: props.onFollow }, "Follow"));
}

// ---------- timer ----------

export function TimerChip(props) {
  const timer = props.timer;
  const [, tick] = useState(0);
  useEffect(function () {
    if (!timer || !timer.endsAt) return undefined;
    const t = setInterval(function () { tick(function (n) { return n + 1; }); }, 500);
    return function () { clearInterval(t); };
  }, [timer]);
  if (!timer) return null;
  const left = timeLeft(timer, props.offset);
  const done = left <= 0;
  const paused = !timer.endsAt;
  return h("button", {
    className: "timer-chip" + (done ? " done" : paused ? " paused" : ""),
    title: (timer.label ? timer.label + ". " : "") + (done ? "Time's up" : paused ? "Paused" : "Time left") + ". Open the session panel to change it.",
    onClick: props.onClick,
  },
    timer.label ? h("span", { className: "timer-label" }, timer.label) : null,
    h("b", null, done ? "Time's up" : clock(left)),
    paused && !done ? h("span", { className: "timer-label" }, "paused") : null);
}

// ---------- dot voting ----------

// Badges on domain events and hotspots: the votes so far, and + / - while voting is open.
export function VoteLayer(props) {
  const ex = props.ex;
  const votes = props.votes;
  const active = !!(ex && votes && (votes.voting || Object.keys(votes.counts || {}).length));
  const [, tick] = useState(0);
  // Follow scrolling, zooming and moved stickies without redrawing the whole page.
  useEffect(function () {
    if (!active || !ex.onChange) return undefined;
    let frame = null;
    const off = ex.onChange(function () {
      if (frame) return;
      frame = requestAnimationFrame(function () { frame = null; tick(function (n) { return n + 1; }); });
    });
    return function () { if (frame) cancelAnimationFrame(frame); if (off) off(); };
  }, [ex, active]);
  if (!active) return null;
  const open = !!(votes.voting && votes.voting.open);
  const a = ex.getAppState();
  const z = a.zoom.value;
  const out = [];
  ex.getSceneElements().forEach(function (el) {
    if (el.type === "text" || el.isDeleted) return;
    const t = stickyTypeOf(el);
    if (!t || VOTE_TYPES.indexOf(t.id) === -1) return;
    const n = (votes.counts && votes.counts[el.id]) || 0;
    const mine = (votes.mine && votes.mine[el.id]) || 0;
    if (!open && !n) return;
    // Top-right corner, turned with the sticky.
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const dx = el.width / 2;
    const dy = -el.height / 2;
    const cos = Math.cos(el.angle || 0);
    const sin = Math.sin(el.angle || 0);
    const sx = cx + dx * cos - dy * sin;
    const sy = cy + dx * sin + dy * cos;
    const vx = (sx + a.scrollX) * z + (a.offsetLeft || 0);
    const vy = (sy + a.scrollY) * z + (a.offsetTop || 0);
    if (vx < -40 || vy < -40 || vx > window.innerWidth + 40 || vy > window.innerHeight + 40) return;
    out.push(h("div", { key: el.id, className: "vote-badge" + (mine ? " mine" : ""), style: { left: vx + "px", top: vy + "px" } },
      open && mine ? h("button", { className: "vote-btn", title: "Take back one of your dots", onClick: function () { props.onVote(el.id, -1); } }, "−") : null,
      h("span", { className: "vote-count", title: n + (n === 1 ? " vote" : " votes") + (mine ? " (" + mine + " yours)" : "") }, String(n)),
      open ? h("button", {
        className: "vote-btn", title: votes.left > 0 ? "Put a dot here" : "You've used all your dots",
        disabled: votes.left <= 0, onClick: function () { props.onVote(el.id, 1); },
      }, "+") : null));
  });
  return h("div", { className: "vote-layer" }, out);
}

function topVoted(ex, votes) {
  if (!ex || !votes) return [];
  const model = stormingModel(ex.getSceneElements(), countsToVotes(votes.counts));
  return model.items.filter(function (it) { return it.votes > 0; })
    .sort(function (x, y) { return y.votes - x.votes || x.x - y.x; }).slice(0, 5);
}

function countsToVotes(counts) {
  const v = {};
  Object.keys(counts || {}).forEach(function (id) { v[id] = { all: counts[id] }; });
  return v;
}

// ---------- export ----------

const MAX_EXPORT_SIDE = 8000;

function exportDims(scale) {
  return function (width, height) {
    let s = scale;
    if (Math.max(width, height) * s > MAX_EXPORT_SIDE) s = MAX_EXPORT_SIDE / Math.max(width, height);
    return { width: Math.round(width * s), height: Math.round(height * s), scale: s };
  };
}

function exportOpts(ex, scale) {
  const a = ex.getAppState();
  return {
    elements: ex.getSceneElements(),
    appState: Object.assign({}, a, { exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: a.viewBackgroundColor || "#ffffff" }),
    files: ex.getFiles(),
    exportPadding: 24,
    getDimensions: exportDims(scale),
  };
}

export async function exportPng(ex, name) {
  const blob = await exportToBlob(Object.assign(exportOpts(ex, 2), { mimeType: "image/png" }));
  download(blob, fileName(name, "png"));
}

// A one-page PDF holding the board as a JPEG picture.
function pdfFromJpeg(jpeg, pxW, pxH) {
  // 96 pixels to the inch; PDF pages can be at most 200 inches a side.
  let w = pxW * 0.75;
  let ht = pxH * 0.75;
  const k = Math.min(1, 14400 / Math.max(w, ht));
  w = Math.round(w * k * 100) / 100;
  ht = Math.round(ht * k * 100) / 100;
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let len = 0;
  function push(x) {
    const b = typeof x === "string" ? enc.encode(x) : x;
    parts.push(b);
    len += b.length;
  }
  function obj(n, body) {
    offsets[n] = len;
    push(n + " 0 obj\n");
    body();
    push("\nendobj\n");
  }
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  obj(1, function () { push("<< /Type /Catalog /Pages 2 0 R >>"); });
  obj(2, function () { push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"); });
  obj(3, function () {
    push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + w + " " + ht + "] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>");
  });
  obj(4, function () {
    push("<< /Type /XObject /Subtype /Image /Width " + pxW + " /Height " + pxH +
      " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
    push(jpeg);
    push("\nendstream");
  });
  const content = "q " + w + " 0 0 " + ht + " 0 0 cm /Im0 Do Q";
  obj(5, function () { push("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream"); });
  const xref = len;
  let table = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) table += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  push(table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  return new Blob(parts, { type: "application/pdf" });
}

export async function exportPdf(ex, name) {
  const canvas = await exportToCanvas(exportOpts(ex, 2));
  const blob = await new Promise(function (resolve, reject) {
    canvas.toBlob(function (b) { if (b) resolve(b); else reject(new Error("canvas")); }, "image/jpeg", 0.92);
  });
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  download(pdfFromJpeg(jpeg, canvas.width, canvas.height), fileName(name, "pdf"));
}

export function exportList(ex, board, counts, format) {
  const model = stormingModel(ex.getSceneElements(), countsToVotes(counts));
  const when = new Date();
  if (format === "json") {
    const text = JSON.stringify(toJson(model, board.name, board.id, when), null, 2) + "\n";
    download(new Blob([text], { type: "application/json" }), fileName(board.name, "json"));
  } else {
    download(new Blob([toMarkdown(model, board.name, when)], { type: "text/markdown" }), fileName(board.name, "md"));
  }
  return model.items.length;
}

// ---------- the panel ----------

const PRESETS = [2, 5, 10, 15];

export function SessionPanel(props) {
  const [tab, setTab] = useState(props.tab || "session");
  useEffect(function () { if (props.tab) setTab(props.tab); }, [props.tab]);
  return h("div", { className: "session-panel", role: "dialog", "aria-label": "Session" },
    h("div", { className: "session-head" },
      h("div", { className: "shape-tabs" },
        ["session", "history", "export"].filter(function (t) { return t !== "history" || props.canEdit; }).map(function (t) {
          return h("button", { key: t, className: "shape-tab" + (tab === t ? " on" : ""), onClick: function () { setTab(t); } },
            t === "session" ? "Session" : t === "history" ? "History" : "Export");
        })),
      h("button", { className: "icon-btn", title: "Close", "aria-label": "Close", onClick: props.onClose }, "✕")),
    h("div", { className: "session-body" },
      tab === "session" ? h(SessionTab, props) : tab === "history" ? h(HistoryTab, props) : h(ExportTab, props)));
}

function Section(props) {
  return h("div", { className: "session-section" }, h("h4", null, props.title), props.children);
}

function SessionTab(props) {
  const sess = props.sess;
  const canEdit = props.canEdit;
  const live = props.live;
  const [mins, setMins] = useState("5");
  const [label, setLabel] = useState("");
  const [dots, setDots] = useState("5");
  const [, tick] = useState(0);
  const timer = sess.timer;
  useEffect(function () {
    if (!timer || !timer.endsAt) return undefined;
    const t = setInterval(function () { tick(function (n) { return n + 1; }); }, 500);
    return function () { clearInterval(t); };
  }, [timer]);
  const votes = sess.votes || {};
  const voting = votes.voting;
  const top = topVoted(props.ex, votes);

  function startTimer(m) {
    const n = Number(m);
    if (!(n > 0)) return;
    props.send({ type: "timer", action: "start", seconds: Math.round(n * 60), label: label.trim() });
  }

  return h("div", null,
    live ? null : h("p", { className: "hint msg" }, "Not connected, so the session tools are paused. They come back when the board reconnects."),
    h(Section, { title: "Facilitator" },
      props.leading
        ? h("div", null,
            h("p", { className: "hint" }, "Everyone on the board sees what you see. Panning and zooming moves them too."),
            h("button", { className: "btn", onClick: props.onStopLeading }, "Stop leading"))
        : sess.leader
          ? h("div", null,
              h("p", { className: "hint" }, sess.leader.name + " is leading." + (props.following ? " You're following." : "")),
              h("div", { className: "row" },
                props.following
                  ? h("button", { className: "btn", onClick: props.onUnfollow }, "Stop following")
                  : h("button", { className: "btn", onClick: props.onFollow }, "Follow"),
                canEdit ? h("button", { className: "btn", disabled: !live, onClick: props.onLead }, "Take the lead") : null))
          : canEdit
            ? h("div", null,
                h("p", { className: "hint" }, "Bring everyone to your view. They follow as you move until they pan away."),
                h("button", { className: "btn primary", disabled: !live, onClick: props.onLead }, "Bring everyone here"))
            : h("p", { className: "hint" }, "No one is leading right now.")),
    h(Section, { title: "Timer" },
      timer
        ? h("div", null,
            h("div", { className: "timer-big" + (timeLeft(timer, sess.offset) <= 0 ? " done" : "") },
              timeLeft(timer, sess.offset) <= 0 ? "Time's up" : clock(timeLeft(timer, sess.offset)),
              timer.label ? h("span", null, timer.label) : null),
            canEdit ? h("div", { className: "row" },
              timer.endsAt
                ? h("button", { className: "btn", disabled: !live, onClick: function () { props.send({ type: "timer", action: "pause" }); } }, "Pause")
                : h("button", { className: "btn", disabled: !live || timeLeft(timer) <= 0, onClick: function () { props.send({ type: "timer", action: "resume" }); } }, "Resume"),
              h("button", { className: "btn", disabled: !live, onClick: function () { props.send({ type: "timer", action: "add", seconds: 60 }); } }, "+1 min"),
              h("button", { className: "btn", disabled: !live, onClick: function () { props.send({ type: "timer", action: "stop" }); } }, "Clear")) : null)
        : canEdit
          ? h("div", null,
              h("input", { className: "session-input", placeholder: "Phase, e.g. Chaotic exploration", value: label, maxLength: 80, onChange: function (e) { setLabel(e.target.value); } }),
              h("div", { className: "row" },
                PRESETS.map(function (p) {
                  return h("button", { key: p, className: "btn", disabled: !live, onClick: function () { startTimer(p); } }, p + " min");
                })),
              h("div", { className: "row" },
                h("input", { className: "session-input small", type: "number", min: 1, max: 240, value: mins, "aria-label": "Minutes", onChange: function (e) { setMins(e.target.value); } }),
                h("span", { className: "hint" }, "min"),
                h("button", { className: "btn primary", disabled: !live, onClick: function () { startTimer(mins); } }, "Start")))
          : h("p", { className: "hint" }, "No timer running.")),
    h(Section, { title: "Dot voting" },
      voting && voting.open
        ? h("div", null,
            h("p", { className: "hint" }, "Voting is open on domain events and hotspots. Use + and − on each sticky. You have " + votes.left + " of " + voting.dots + " dots left."),
            canEdit ? h("button", { className: "btn", disabled: !live, onClick: function () { props.send({ type: "voting", action: "end" }); } }, "End voting") : null)
        : h("div", null,
            voting ? h("p", { className: "hint" }, "Voting has ended. The dots stay on the board until you clear them.") : null,
            canEdit ? h("div", { className: "row" },
              h("input", { className: "session-input small", type: "number", min: 1, max: 20, value: dots, "aria-label": "Dots each", onChange: function (e) { setDots(e.target.value); } }),
              h("span", { className: "hint" }, "dots each"),
              h("button", { className: "btn primary", disabled: !live, onClick: function () {
                const n = Math.round(Number(dots));
                if (n >= 1 && n <= 20) props.send({ type: "voting", action: "start", dots: n });
              } }, voting ? "New round" : "Start voting"),
              voting ? h("button", { className: "btn", disabled: !live, onClick: function () { props.send({ type: "voting", action: "clear" }); } }, "Clear dots") : null)
              : voting ? null : h("p", { className: "hint" }, "No vote running.")),
      top.length ? h("ol", { className: "top-votes" }, top.map(function (it) {
        return h("li", { key: it.id }, h("b", null, it.votes), " " + (it.text || "(no text)") + " · " + it.typeName);
      })) : null));
}

function HistoryTab(props) {
  const [list, setList] = useState(null);
  const [canRestore, setCanRestore] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  function load() {
    props.api("GET", "/api/boards/" + props.boardId + "/snapshots").then(function (d) {
      setList(d.snapshots || []);
      setCanRestore(!!d.canRestore);
    }).catch(function () { setMsg({ bad: true, text: "Couldn't load the history." }); });
  }
  useEffect(load, [props.boardId, props.restoredAt]);

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      props.flush();
      await props.api("POST", "/api/boards/" + props.boardId + "/snapshots", { label: "" });
      setMsg({ text: "Saved a snapshot of the board as it is now." });
      load();
    } catch (e) {
      setMsg({ bad: true, text: e.message === "storage_full" ? "The whiteboard is out of space, so no snapshot was saved." : "Couldn't save a snapshot." });
    }
    setBusy(false);
  }

  async function restore(snap) {
    if (!confirm("Restore the board to “" + snap.label + "” from " + sinceText(snap.created_at) + "? Everyone on the board sees the change. The board as it is now is saved first, so you can undo this.")) return;
    setBusy(true);
    setMsg(null);
    try {
      await props.api("POST", "/api/boards/" + props.boardId + "/snapshots/" + encodeURIComponent(snap.id) + "/restore");
      props.onRestored(snap);
      setMsg({ text: "Restored. The board from just before is saved at the top of this list." });
      load();
    } catch (e) {
      setMsg({ bad: true, text: "Couldn't restore that snapshot." });
    }
    setBusy(false);
  }

  return h("div", null,
    h("p", { className: "hint" }, "The board saves itself every 10 minutes while people work on it, and before a large part of it is removed." +
      (canRestore ? "" : " Only the board's owner can restore.")),
    h("button", { className: "btn", disabled: busy, onClick: save }, "Save a snapshot now"),
    msg ? h("p", { className: "hint" + (msg.bad ? " msg" : " ok") }, msg.text) : null,
    list === null ? h("p", { className: "hint" }, "Loading…")
      : !list.length ? h("p", { className: "hint" }, "No snapshots yet.")
      : h("div", { className: "snap-list" }, list.map(function (s) {
          return h("div", { key: s.id, className: "snap" },
            h("div", { className: "snap-text" },
              h("b", null, s.label),
              h("span", null, sinceText(s.created_at) + " · " + s.item_count + (s.item_count === 1 ? " item" : " items") +
                (s.created_by ? " · " + s.created_by.split("@")[0] : ""))),
            canRestore ? h("button", { className: "btn", disabled: busy, onClick: function () { restore(s); } }, "Restore") : null);
        })));
}

function ExportTab(props) {
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  async function run(kind) {
    const ex = props.ex;
    if (!ex) return;
    setBusy(true);
    setMsg(null);
    try {
      if (!ex.getSceneElements().length && (kind === "png" || kind === "pdf")) {
        setMsg({ bad: true, text: "The board is empty, so there's nothing to export." });
      } else if (kind === "png") {
        await exportPng(ex, props.board.name);
      } else if (kind === "pdf") {
        await exportPdf(ex, props.board.name);
      } else {
        const n = exportList(ex, props.board, (props.sess.votes || {}).counts, kind);
        setMsg({ text: n ? "Exported " + n + (n === 1 ? " sticky." : " stickies.") : "Exported, but the board has no event storming stickies yet." });
      }
    } catch (e) {
      setMsg({ bad: true, text: "Couldn't export the board. It may be too large; try removing big images." });
    }
    setBusy(false);
  }
  return h("div", null,
    h(Section, { title: "Picture" },
      h("p", { className: "hint" }, "The whole board, on a light background."),
      h("div", { className: "row" },
        h("button", { className: "btn", disabled: busy, onClick: function () { run("png"); } }, "PNG"),
        h("button", { className: "btn", disabled: busy, onClick: function () { run("pdf"); } }, "PDF"))),
    h(Section, { title: "Event storming list" },
      h("p", { className: "hint" }, "Domain events, commands, actors, aggregates, policies, read models, external systems, hotspots and opportunities, grouped by bounded context (frame) in timeline order, with dot votes."),
      h("div", { className: "row" },
        h("button", { className: "btn", disabled: busy, onClick: function () { run("md"); } }, "Markdown"),
        h("button", { className: "btn", disabled: busy, onClick: function () { run("json"); } }, "JSON"))),
    msg ? h("p", { className: "hint" + (msg.bad ? " msg" : " ok") }, msg.text) : null);
}

// ---------- new board ----------

export function NewBoardDialog(props) {
  const [templates, setTemplates] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(function () {
    props.api("GET", "/api/templates").then(function (d) { setTemplates(d.templates || []); }).catch(function () { setTemplates([]); });
  }, []);
  function pick(t) {
    if (busy) return;
    setBusy(true);
    Promise.resolve(props.onCreate(t)).finally(function () { setBusy(false); });
  }
  const choices = [{ id: "blank", name: "Blank board", description: "An empty board." }].concat((templates || []).map(function (t) {
    return { id: t.id, name: t.name + " event storming", description: t.description };
  }));
  return h("div", { className: "modal-back", onClick: function (e) { if (e.target === e.currentTarget) props.onClose(); } },
    h("div", { className: "modal", role: "dialog", "aria-label": "New board" },
      h("div", { className: "modal-head" },
        h("h2", null, "New board"),
        h("button", { className: "icon-btn", onClick: props.onClose, "aria-label": "Close" }, "✕")),
      templates === null ? h("p", { className: "hint" }, "Loading…") : null,
      h("div", { className: "tpl-list" }, choices.map(function (c) {
        return h("button", { key: c.id, className: "tpl", disabled: busy, onClick: function () { pick(c); } },
          h("b", null, c.name),
          h("span", null, c.description));
      }))));
}
