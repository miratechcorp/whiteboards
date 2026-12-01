// Ready-made event storming boards: timeline lanes, bounded-context frames and a
// legend, built as Excalidraw elements. Used when someone picks a template for a new
// board in the app, and by the agent tool create_board.
// Lanes, labels and guides are locked so stickies can be dropped on them without
// moving them by accident (select one and unlock it to change it).
// No template literals on purpose (see worker/index.js).

import { generateNKeysBetween } from "fractional-indexing";
import { STICKY_TYPES } from "../public/stickies.js";

export const TEMPLATES = [
  { id: "big_picture", name: "Big Picture",
    description: "Explore a whole business flow: a timeline with lanes for people and external systems, domain events, and hotspots, plus frames to group events into bounded contexts." },
  { id: "process_modeling", name: "Process Modeling",
    description: "Model one process with the event storming grammar: actor, command, aggregate, event, policy and read model, in a happy path and an alternative path." },
  { id: "software_design", name: "Software Design",
    description: "Design bounded contexts: one frame per context with lanes for commands, aggregates, events, policies and read models, plus external systems and hotspots." },
];

export function findTemplate(id) {
  const v = String(id || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!v || v === "blank" || v === "none") return null;
  return TEMPLATES.find(function (t) { return t.id === v || t.name.toLowerCase().replace(/\s+/g, "_") === v; }) || undefined;
}

const ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-";

function newId() {
  const b = crypto.getRandomValues(new Uint8Array(21));
  let s = "";
  for (let i = 0; i < b.length; i++) s += ID_CHARS[b[i] & 63];
  return s;
}

function rint() {
  return crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
}

function typeById(id) {
  return STICKY_TYPES.find(function (t) { return t.id === id; });
}

const LANE_FILL = "#f1f3f5";
const LANE_STROKE = "#ced4da";
const MUTED = "#495057";

// A builder that collects elements in stacking order.
function makeBoard() {
  const out = [];
  const now = Date.now();
  function base(type, x, y, w, h, extra) {
    const el = {
      id: newId(), type: type, x: x, y: y, width: w, height: h, angle: 0,
      strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
      strokeWidth: 2, strokeStyle: "solid", roughness: 0, opacity: 100,
      groupIds: [], frameId: null, index: null, roundness: null,
      seed: rint(), version: 1, versionNonce: rint(), isDeleted: false,
      boundElements: null, updated: now, link: null, locked: true,
    };
    Object.assign(el, extra || {});
    out.push(el);
    return el;
  }
  // Widths are generous estimates (the app measures text when it's edited); extra
  // width on left-aligned text doesn't show.
  function text(x, y, s, size, extra) {
    const lines = s.split("\n");
    let longest = 0;
    lines.forEach(function (l) { if (l.length > longest) longest = l.length; });
    return base("text", x, y, Math.ceil(longest * size * 0.62) + 8, Math.ceil(lines.length * size * 1.25), Object.assign({
      strokeColor: MUTED, text: s, originalText: s, fontSize: size, fontFamily: 6,
      textAlign: "left", verticalAlign: "top", containerId: null, autoResize: true, lineHeight: 1.25,
    }, extra || {}));
  }
  function lane(x, y, w, h, label, typeId, frame) {
    const extra = frame ? { frameId: frame } : {};
    base("rectangle", x, y, w, h, Object.assign({ backgroundColor: LANE_FILL, strokeColor: LANE_STROKE, strokeWidth: 1, roundness: { type: 3 } }, extra));
    let tx = x + 16;
    const t = typeId && typeById(typeId);
    if (t) {
      base("rectangle", x + 16, y + 14, 22, 22, Object.assign({ backgroundColor: t.fill, strokeColor: "transparent", strokeWidth: 1, roundness: { type: 3 } }, extra));
      tx = x + 48;
    }
    text(tx, y + 12, label, 20, extra);
  }
  function arrow(x, y, len, extra) {
    return base("arrow", x, y, len, 0, Object.assign({
      strokeColor: "#868e96", strokeWidth: 2, roundness: { type: 2 },
      points: [[0, 0], [len, 0]], lastCommittedPoint: null, startBinding: null, endBinding: null,
      startArrowhead: null, endArrowhead: "arrow", elbowed: false,
    }, extra || {}));
  }
  function card(x, y, w, h, label, fill) {
    const c = base("rectangle", x, y, w, h, { backgroundColor: fill, strokeColor: "transparent", strokeWidth: 1, roundness: { type: 3 } });
    const fs = 16;
    const tw = Math.ceil(label.length * fs * 0.62) + 8;
    const th = Math.ceil(fs * 1.25);
    const t = base("text", x + (w - tw) / 2, y + (h - th) / 2, tw, th, {
      strokeColor: "#1e1e1e", text: label, originalText: label, fontSize: fs, fontFamily: 6,
      textAlign: "center", verticalAlign: "middle", containerId: c.id, autoResize: true, lineHeight: 1.25,
    });
    c.boundElements = [{ type: "text", id: t.id }];
    return c;
  }
  // A frame is listed after the elements inside it.
  function frame(x, y, w, h, name, fill) {
    const id = newId();
    fill(id);
    const f = base("frame", x, y, w, h, { name: name, strokeColor: "#868e96", strokeWidth: 2, locked: false });
    f.id = id;
    return f;
  }
  function legend(x, y) {
    const rowH = 40;
    const h = 60 + STICKY_TYPES.length * rowH;
    base("rectangle", x, y, 640, h, { backgroundColor: "#ffffff", strokeColor: LANE_STROKE, strokeWidth: 1, roundness: { type: 3 } });
    text(x + 16, y + 14, "Legend", 20, { strokeColor: "#1e1e1e" });
    STICKY_TYPES.forEach(function (t, i) {
      const ry = y + 54 + i * rowH;
      base("rectangle", x + 16, ry, 26, 26, { backgroundColor: t.fill, strokeColor: "transparent", strokeWidth: 1, roundness: { type: 3 }, angle: t.angle || 0 });
      text(x + 56, ry + 3, t.name + ": " + t.meaning, 16);
    });
  }
  function done() {
    let keys;
    try { keys = generateNKeysBetween(null, null, out.length); } catch (e) { keys = null; }
    out.forEach(function (el, i) { el.index = keys ? keys[i] : null; });
    return out;
  }
  return { base: base, text: text, lane: lane, arrow: arrow, card: card, frame: frame, legend: legend, done: done };
}

function header(b, title, lines) {
  b.text(0, -230, title, 36, { strokeColor: "#1e1e1e" });
  b.text(0, -170, lines, 18);
}

function bigPicture() {
  const b = makeBoard();
  const W = 3000;
  header(b, "Big Picture event storming",
    "Put domain events in time order, left to right. Mark hotspots where people disagree or don't know.\n" +
    "As boundaries emerge, drag events into a bounded-context frame below.");
  b.text(0, -96, "Timeline: earliest on the left", 16);
  b.arrow(0, -60, W);
  b.lane(0, 0, W, 240, "People and external systems", "actor");
  b.lane(0, 260, W, 520, "Domain events (past tense)", "event");
  b.lane(0, 800, W, 240, "Hotspots and opportunities", "hotspot");
  b.text(0, 1070, "Bounded contexts", 22, { strokeColor: "#1e1e1e" });
  for (let i = 0; i < 3; i++) {
    b.frame(i * 1020, 1140, 960, 560, "Bounded context " + (i + 1), function () {});
  }
  b.legend(W + 80, 0);
  return b.done();
}

function processModeling() {
  const b = makeBoard();
  const W = 3000;
  header(b, "Process Modeling event storming",
    "Model one process left to right. An actor looks at a read model and issues a command; the aggregate\n" +
    "handles it and records a domain event; a policy reacts to the event with the next command.");
  b.text(0, -60, "The grammar", 20, { strokeColor: "#1e1e1e" });
  const steps = [["read_model", "Read model"], ["actor", "Actor"], ["command", "Command"], ["aggregate", "Aggregate"],
    ["event", "Domain event"], ["policy", "Policy"], ["command", "Next command"]];
  steps.forEach(function (s, i) {
    const x = i * 200;
    b.card(x, -10, 150, 80, s[1], typeById(s[0]).fill);
    if (i < steps.length - 1) b.arrow(x + 156, 30, 38);
  });
  b.frame(0, 150, W, 780, "Bounded context: name it", function (fid) {
    b.text(40, 180, "Timeline", 16, { frameId: fid });
    b.arrow(40, 215, W - 80, { frameId: fid });
    b.lane(40, 250, W - 80, 320, "Happy path", null, fid);
    b.lane(40, 590, W - 80, 320, "Alternative path (failures, edge cases)", null, fid);
  });
  b.legend(W + 80, -10);
  return b.done();
}

function softwareDesign() {
  const b = makeBoard();
  const FW = 1500, GAP = 60;
  header(b, "Software Design event storming",
    "Design each bounded context: the commands it handles, the aggregates that enforce the rules,\n" +
    "the events they record, the policies that react, and the read models people need.");
  const lanes = [["Commands", "command"], ["Aggregates", "aggregate"], ["Domain events", "event"], ["Policies", "policy"], ["Read models", "read_model"]];
  ["Bounded context A", "Bounded context B"].forEach(function (name, k) {
    const fx = k * (FW + GAP);
    b.frame(fx, 0, FW, 1240, name, function (fid) {
      b.arrow(fx + 40, 45, FW - 80, { frameId: fid });
      lanes.forEach(function (l, i) {
        b.lane(fx + 40, 80 + i * 228, FW - 80, 210, l[0], l[1], fid);
      });
    });
  });
  const W = FW * 2 + GAP;
  b.lane(0, 1300, W, 230, "External systems and other contexts", "external_system");
  b.lane(0, 1550, W, 230, "Hotspots", "hotspot");
  b.legend(W + 80, 0);
  return b.done();
}

export function templateElements(id) {
  if (id === "big_picture") return bigPicture();
  if (id === "process_modeling") return processModeling();
  if (id === "software_design") return softwareDesign();
  return [];
}
