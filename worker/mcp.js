// MCP server: lets an AI agent (Claude, Claude Code, any MCP client) read and
// draw on boards as the signed-in person who connected it.
//
// Transport: Streamable HTTP, stateless. Every request is one POST of a JSON-RPC
// message (or a batch) and gets one JSON answer; there is no session and no
// server-sent stream, which keeps it cheap on the Workers free plan.
//
// The agent only ever has its person's access: it sees the boards they own or
// accepted an invite to, and can change only the ones they can edit. Changes go
// through the board's live room, so everyone on the board sees them appear.
//
// No template literals on purpose (see index.js).
import { generateNKeysBetween } from "fractional-indexing";
import { GENERIC, genericSvg } from "../public/shapes-data.js";
import { STICKY_TYPES, stickyType, stickyTypeOf } from "../public/stickies.js";
import { stormingModel, toMarkdown, toJson } from "../public/storming.js";
import { TEMPLATES } from "./templates.js";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_ADD = 300;
const MAX_UPDATE = 300;
const MAX_DELETE = 500;
const MAX_LIST = 1500;
const MAX_TEXT = 2000;
const COORD_LIMIT = 1000000;
const BOUND_PAD = 5;
const ICON_SIZE = 64;

// ---------- colours and event storming ----------

const FILL = {
  yellow: "#ffec99", orange: "#ffc078", blue: "#a5d8ff", purple: "#d0bfff", green: "#b2f2bb",
  pink: "#ffc9c9", red: "#ffa8a8", gray: "#e9ecef", grey: "#e9ecef", white: "#ffffff",
  transparent: "transparent", none: "transparent",
};
const STROKE = {
  black: "#1e1e1e", gray: "#868e96", grey: "#868e96", red: "#e03131", green: "#2f9e44",
  blue: "#1971c2", orange: "#f08c00", purple: "#9c36b5", pink: "#c2255c", white: "#ffffff",
  transparent: "transparent", none: "transparent",
};
// Event storming roles come from public/stickies.js, shared with the Shapes panel.
const ROLE_IDS = STICKY_TYPES.map(function (t) { return t.id.replace(/_/g, " "); }).join(", ");

function colorName(map, value) {
  if (!value) return null;
  const v = String(value).toLowerCase();
  for (const k in map) {
    if (map[k] === v && k !== "grey" && k !== "none") return k;
  }
  return value;
}

function pickColor(map, value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const v = String(value).trim().toLowerCase();
  if (map[v]) return map[v];
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?([0-9a-f]{2})?$/.test(v)) return v;
  throw new ToolError("Unknown colour " + JSON.stringify(String(value)) + ". Use a name (" + Object.keys(map).join(", ") + ") or a hex code like #ffc078.");
}

// ---------- small helpers ----------

class ToolError extends Error {}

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

function num(v, name, fallback) {
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  if (!isFinite(n) || Math.abs(n) > COORD_LIMIT) throw new ToolError(name + " must be a number.");
  return n;
}

function size(v, name, fallback, min) {
  const n = num(v, name, fallback);
  if (n === undefined) return n;
  if (n < (min || 1) || n > 20000) throw new ToolError(name + " must be between " + (min || 1) + " and 20000.");
  return n;
}

function cleanText(t) {
  return String(t === undefined || t === null ? "" : t).replace(/\r\n?/g, "\n").slice(0, MAX_TEXT);
}

function round(n) {
  return Math.round(n * 10) / 10;
}

function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 32768) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  }
  return btoa(bin);
}

function svgDataUrl(svg) {
  return "data:image/svg+xml;base64," + bytesToB64(new TextEncoder().encode(svg));
}

// ---------- text layout (an estimate; the app re-measures when someone edits) ----------

function charWidth(fontSize) {
  return fontSize * 0.6;
}

function wrap(text, maxWidth, fontSize) {
  const maxChars = Math.max(3, Math.floor(maxWidth / charWidth(fontSize)));
  const out = [];
  text.split("\n").forEach(function (para) {
    const words = para.split(/ +/);
    let line = "";
    words.forEach(function (w) {
      while (w.length > maxChars) {
        if (line) { out.push(line); line = ""; }
        out.push(w.slice(0, maxChars));
        w = w.slice(maxChars);
      }
      if (!line) line = w;
      else if ((line + " " + w).length <= maxChars) line = line + " " + w;
      else { out.push(line); line = w; }
    });
    out.push(line);
  });
  return out;
}

function measure(lines, fontSize) {
  let longest = 0;
  lines.forEach(function (l) { if (l.length > longest) longest = l.length; });
  return { width: Math.max(1, longest * charWidth(fontSize)), height: lines.length * fontSize * 1.25 };
}

function boundMaxWidth(c) {
  if (c.type === "ellipse") return Math.round(c.width / 2 * Math.SQRT2) - BOUND_PAD * 2;
  if (c.type === "diamond") return Math.round(c.width / 2) - BOUND_PAD * 2;
  if (c.type === "arrow" || c.type === "line") return 260;
  return c.width - BOUND_PAD * 2;
}

function minContainerHeight(c, textHeight) {
  if (c.type === "ellipse") return Math.ceil((textHeight + BOUND_PAD * 2) * Math.SQRT2);
  if (c.type === "diamond") return Math.ceil((textHeight + BOUND_PAD * 2) * 2);
  return Math.ceil(textHeight + BOUND_PAD * 2);
}

function linePoints(el) {
  return el.points.map(function (p) { return [el.x + p[0], el.y + p[1]]; });
}

function midPoint(el) {
  const pts = linePoints(el);
  if (pts.length % 2 === 1) return pts[(pts.length - 1) / 2];
  const a = pts[pts.length / 2 - 1], b = pts[pts.length / 2];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// Lay out a container's text: wrap it, grow the container if it doesn't fit,
// and centre the text. Returns [container, text], both changed in place.
function layoutBound(container, textEl) {
  const fontSize = textEl.fontSize;
  const lines = wrap(textEl.originalText, Math.max(20, boundMaxWidth(container)), fontSize);
  const m = measure(lines, fontSize);
  textEl.text = lines.join("\n");
  textEl.width = m.width;
  textEl.height = m.height;
  let cx, cy;
  if (container.type === "arrow" || container.type === "line") {
    const mid = midPoint(container);
    cx = mid[0]; cy = mid[1];
  } else {
    const need = minContainerHeight(container, m.height);
    if (container.height < need) container.height = need;
    cx = container.x + container.width / 2;
    cy = container.y + container.height / 2;
  }
  textEl.x = cx - m.width / 2;
  textEl.y = cy - m.height / 2;
  return [container, textEl];
}

// ---------- building elements ----------

function base(type, x, y, w, h) {
  return {
    id: newId(), type: type, x: x, y: y, width: w, height: h, angle: 0,
    strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid",
    strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100,
    groupIds: [], frameId: null, index: null, roundness: null,
    seed: rint(), version: 1, versionNonce: rint(), isDeleted: false,
    boundElements: null, updated: Date.now(), link: null, locked: false,
  };
}

function textElement(x, y, text, fontSize, fontFamily, opts) {
  const el = base("text", x, y, 1, 1);
  Object.assign(el, {
    strokeColor: (opts && opts.color) || "#1e1e1e",
    text: text, originalText: text, fontSize: fontSize, fontFamily: fontFamily,
    textAlign: (opts && opts.align) || "left", verticalAlign: (opts && opts.valign) || "top",
    containerId: (opts && opts.containerId) || null, autoResize: true, lineHeight: 1.25,
  });
  const m = measure(text.split("\n"), fontSize);
  el.width = m.width;
  el.height = m.height;
  return el;
}

function boundText(container, text, fontSize, color) {
  const t = textElement(container.x, container.y, text, fontSize, 5, {
    align: "center", valign: "middle", containerId: container.id, color: color || "#1e1e1e",
  });
  container.boundElements = (container.boundElements || []).concat([{ type: "text", id: t.id }]);
  layoutBound(container, t);
  return t;
}

function bump(el, patch) {
  return Object.assign({}, el, patch || {}, { version: (el.version || 0) + 1, versionNonce: rint(), updated: Date.now() });
}

function box(el) {
  return { x: el.x, y: el.y, w: el.width, h: el.height, cx: el.x + el.width / 2, cy: el.y + el.height / 2, type: el.type };
}

// Where a line from the middle of b towards (tx, ty) leaves b's outline, plus a gap.
function edgePoint(b, tx, ty, gap) {
  const dx = tx - b.cx, dy = ty - b.cy;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const hw = Math.max(b.w / 2, 1), hh = Math.max(b.h / 2, 1);
  let t;
  if (b.type === "ellipse") t = 1 / Math.sqrt((ux * ux) / (hw * hw) + (uy * uy) / (hh * hh));
  else if (b.type === "diamond") t = 1 / (Math.abs(ux) / hw + Math.abs(uy) / hh);
  else t = Math.min(ux === 0 ? Infinity : hw / Math.abs(ux), uy === 0 ? Infinity : hh / Math.abs(uy));
  return [b.cx + ux * (t + gap), b.cy + uy * (t + gap)];
}

function setPoints(el, abs) {
  el.x = abs[0][0];
  el.y = abs[0][1];
  el.points = abs.map(function (p) { return [p[0] - el.x, p[1] - el.y]; });
  let minX = 0, maxX = 0, minY = 0, maxY = 0;
  el.points.forEach(function (p) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  });
  el.width = maxX - minX;
  el.height = maxY - minY;
}

// Re-aim a connector's bound ends at the current positions of what it connects.
function reroute(arrow, lookup) {
  const abs = linePoints(arrow);
  const s = arrow.startBinding && lookup(arrow.startBinding.elementId);
  const e = arrow.endBinding && lookup(arrow.endBinding.elementId);
  const sb = s && !s.isDeleted ? box(s) : null;
  const eb = e && !e.isDeleted ? box(e) : null;
  const n = abs.length;
  if (sb) {
    const aim = n > 2 ? abs[1] : (eb ? [eb.cx, eb.cy] : abs[n - 1]);
    abs[0] = edgePoint(sb, aim[0], aim[1], arrow.startBinding.gap || 8);
  }
  if (eb) {
    const aim = n > 2 ? abs[n - 2] : (sb ? [sb.cx, sb.cy] : abs[0]);
    abs[n - 1] = edgePoint(eb, aim[0], aim[1], arrow.endBinding.gap || 8);
  }
  setPoints(arrow, abs);
  return arrow;
}

// ---------- icons ----------

const PACK_BASES = {
  aws: "https://cdn.jsdelivr.net/npm/@squinch/pack-aws@0.24.0/",
  azure: "https://cdn.jsdelivr.net/npm/@squinch/pack-azure@0.24.0/",
};
const packCache = {};

async function loadPack(set) {
  const hit = packCache[set];
  if (hit && Date.now() - hit.at < 86400000) return hit.icons;
  const r = await fetch(PACK_BASES[set] + "pack.json");
  if (!r.ok) throw new ToolError("Couldn't load the " + set.toUpperCase() + " icon list just now; try again shortly.");
  const j = await r.json();
  packCache[set] = { at: Date.now(), icons: j.icons || {} };
  return packCache[set].icons;
}

async function allIcons(sets) {
  const out = [];
  if (sets.indexOf("generic") !== -1) {
    GENERIC.forEach(function (e) { out.push({ icon: "generic:" + e[0], title: e[1], category: e[2] }); });
  }
  for (let i = 0; i < sets.length; i++) {
    if (!PACK_BASES[sets[i]]) continue;
    const icons = await loadPack(sets[i]);
    Object.keys(icons).forEach(function (id) {
      out.push({ icon: sets[i] + ":" + id, title: icons[id].title, category: icons[id].category });
    });
  }
  return out;
}

function parseIcon(value) {
  const s = String(value || "").trim().toLowerCase();
  if (!s) throw new ToolError("An icon needs \"icon\", like \"generic:database\", \"aws:lambda\" or \"azure:sql-database\". Use find_icons to search.");
  const i = s.indexOf(":");
  const set = i === -1 ? "generic" : s.slice(0, i);
  const id = i === -1 ? s : s.slice(i + 1);
  if (set !== "generic" && !PACK_BASES[set]) throw new ToolError("Icon sets are generic, aws and azure; got " + JSON.stringify(set) + ".");
  return { set: set, id: id };
}

// Returns { title, dataURL } for an icon, fetching official icons unmodified.
async function iconFile(set, id) {
  if (set === "generic") {
    const e = GENERIC.find(function (x) { return x[0] === id; });
    if (!e) throw new ToolError("No generic icon " + JSON.stringify(id) + ". Use find_icons to search.");
    return { title: e[1], dataURL: svgDataUrl(genericSvg(e)) };
  }
  const icons = await loadPack(set);
  const ic = icons[id];
  if (!ic) throw new ToolError("No " + set + " icon " + JSON.stringify(id) + ". Use find_icons to search.");
  const r = await fetch(PACK_BASES[set] + "icons/" + ic.file);
  if (!r.ok) throw new ToolError("Couldn't load the " + set + " icon " + id + " just now; try again shortly.");
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > 1000000) throw new ToolError("That icon is too large.");
  return { title: ic.title, dataURL: "data:image/svg+xml;base64," + bytesToB64(bytes) };
}

// ---------- reading a board ----------

function maxIndex(list) {
  let max = null;
  list.forEach(function (el) {
    if (typeof el.index === "string" && el.index && (max === null || el.index > max)) max = el.index;
  });
  return max;
}

function newIndexes(scene, n) {
  if (!n) return [];
  try {
    return generateNKeysBetween(maxIndex(Array.from(scene.values())), null, n);
  } catch (e) {
    // Leave them unset; the app gives them a place in the stack when it loads them.
    return new Array(n).fill(null);
  }
}

// Maps the ids an agent sees to the elements behind them: a container's text
// to the container, an icon's label to the icon.
function makeResolver(scene) {
  const iconByGroup = new Map();
  scene.forEach(function (el) {
    if (!el.isDeleted && el.type === "image" && el.groupIds && el.groupIds.length) iconByGroup.set(el.groupIds[0], el.id);
  });
  return function (id) {
    const el = scene.get(id);
    if (!el) return null;
    if (el.type === "text" && el.containerId && scene.get(el.containerId)) return scene.get(el.containerId);
    if (el.type === "text" && el.groupIds && el.groupIds.length && iconByGroup.has(el.groupIds[0])) {
      return scene.get(iconByGroup.get(el.groupIds[0]));
    }
    return el;
  };
}

function boundTextOf(scene, container) {
  const b = (container.boundElements || []).find(function (x) { return x.type === "text"; });
  const t = b && scene.get(b.id);
  if (t && !t.isDeleted && t.containerId === container.id) return t;
  let found = null;
  scene.forEach(function (el) { if (!found && el.type === "text" && !el.isDeleted && el.containerId === container.id) found = el; });
  return found;
}

function iconLabelOf(scene, image) {
  const g = image.groupIds && image.groupIds[0];
  if (!g) return null;
  let found = null;
  scene.forEach(function (el) {
    if (!found && el.type === "text" && !el.isDeleted && !el.containerId && el.groupIds && el.groupIds[0] === g) found = el;
  });
  return found;
}

function isNote(el) {
  return el.type === "rectangle" && el.strokeColor === "transparent" && el.backgroundColor && el.backgroundColor !== "transparent";
}

function summarize(scene) {
  const resolve = makeResolver(scene);
  const list = Array.from(scene.values()).filter(function (el) { return !el.isDeleted; });
  list.sort(function (a, b) {
    const x = a.index, y = b.index;
    if (x && y) return x < y ? -1 : (x > y ? 1 : 0);
    return x ? -1 : (y ? 1 : 0);
  });
  const out = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  list.forEach(function (el) {
    minX = Math.min(minX, el.x); minY = Math.min(minY, el.y);
    maxX = Math.max(maxX, el.x + el.width); maxY = Math.max(maxY, el.y + el.height);
    if (el.type === "text" && resolve(el.id) !== el) return; // folded into its container or icon
    const s = { id: el.id, kind: el.type, x: round(el.x), y: round(el.y), width: round(el.width), height: round(el.height) };
    if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") {
      if (isNote(el)) {
        s.kind = "note";
        s.color = colorName(FILL, el.backgroundColor);
        const st = stickyTypeOf(el);
        if (st) s.role = st.id.replace(/_/g, " ");
      } else {
        if (el.backgroundColor && el.backgroundColor !== "transparent") s.color = colorName(FILL, el.backgroundColor);
        if (el.strokeColor !== "#1e1e1e") s.stroke = colorName(STROKE, el.strokeColor);
        if (el.strokeStyle && el.strokeStyle !== "solid") s.dashed = true;
      }
      const t = boundTextOf(scene, el);
      if (t) s.text = t.originalText || t.text;
    } else if (el.type === "text") {
      s.text = el.originalText || el.text;
      s.fontSize = el.fontSize;
      if (el.strokeColor !== "#1e1e1e") s.color = colorName(STROKE, el.strokeColor);
    } else if (el.type === "image") {
      const f = String(el.fileId || "");
      if (f.indexOf("wbshape-") === 0) {
        s.kind = "icon";
        const rest = f.slice(8);
        const dash = rest.indexOf("-");
        s.icon = dash === -1 ? rest : rest.slice(0, dash) + ":" + rest.slice(dash + 1);
      }
      const t = iconLabelOf(scene, el);
      if (t) s.text = t.originalText || t.text;
    } else if (el.type === "arrow" || el.type === "line") {
      const pts = linePoints(el);
      s.start = [round(pts[0][0]), round(pts[0][1])];
      s.end = [round(pts[pts.length - 1][0]), round(pts[pts.length - 1][1])];
      delete s.width; delete s.height; delete s.x; delete s.y;
      if (el.startBinding && scene.get(el.startBinding.elementId) && !scene.get(el.startBinding.elementId).isDeleted) s.from = el.startBinding.elementId;
      if (el.endBinding && scene.get(el.endBinding.elementId) && !scene.get(el.endBinding.elementId).isDeleted) s.to = el.endBinding.elementId;
      if (el.strokeColor !== "#1e1e1e") s.color = colorName(STROKE, el.strokeColor);
      if (el.strokeStyle && el.strokeStyle !== "solid") s.dashed = true;
      const t = boundTextOf(scene, el);
      if (t) s.text = t.originalText || t.text;
    } else if (el.type === "frame" || el.type === "magicframe") {
      s.kind = "frame";
      if (el.name) s.text = el.name;
    } else if (el.type === "freedraw") {
      s.kind = "drawing";
    }
    if (s.text && s.text.length > 500) s.text = s.text.slice(0, 500) + "…";
    out.push(s);
  });
  const bounds = out.length ? { minX: round(minX), minY: round(minY), maxX: round(maxX), maxY: round(maxY) } : null;
  return { elements: out, bounds: bounds };
}

// ---------- the tools ----------

const ELEMENT_TYPES = ["note", "rectangle", "ellipse", "diamond", "text", "icon", "arrow", "line"];

const TOOLS = [
  {
    name: "list_boards",
    title: "List boards",
    description: "List the whiteboards you can open: your own, and boards others shared with you (with your role: owner, write or read). Read-only boards can be looked at but not drawn on.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "create_board",
    title: "Create a board",
    description: "Create a new whiteboard owned by you and return its id and link. It starts empty, or laid out for an event storming session when you pick a template: " +
      TEMPLATES.map(function (t) { return t.id + " (" + t.description + ")"; }).join("; ") + ".",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The board's name." },
        template: { type: "string", enum: ["blank"].concat(TEMPLATES.map(function (t) { return t.id; })), description: "Optional starting layout; blank (the default) is an empty board." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "get_board",
    title: "Read a board",
    description: "Read what is on a board: every note, shape, icon, text, arrow and line with its id, kind, position (x, y = top-left), size, text and colour. Arrows list the ids they connect (from, to). bounds is the area the drawing covers, useful for placing new things beside it. Coordinates grow right (x) and down (y).",
    inputSchema: {
      type: "object",
      properties: { board_id: { type: "string", description: "The board's id from list_boards (its exact name also works)." } },
      required: ["board_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "add_elements",
    title: "Draw on a board",
    description:
      "Add notes, shapes, icons, text, arrows and lines to a board. People on the board see them appear live.\n" +
      "Positions are the top-left corner in board units; a note is 200x200 by default. Leave x and y out to place things in a row to the right of the existing drawing.\n" +
      "Give an element a ref (any name) to point arrows at it in the same call; arrows can also connect to existing ids from get_board. Arrows attach to what they connect and follow it when it moves.\n" +
      "Event storming: use type \"note\" with a role for the standard sticky (same as the board's Stickies panel): event (orange), command (blue), actor (small yellow), aggregate (big pale yellow), policy (lilac), read model (green), external system (wide pink, for third-party dependencies), hotspot (neon pink, askew; questions and risks), opportunity (bright green, askew). A flow usually runs left to right in time: e.g. actor at y=0, command and event below it, with ~40 units between notes.\n" +
      "Colours: fills yellow, orange, blue, purple, green, pink, red, gray, white or hex; strokes and text black, gray, red, green, blue, orange, purple or hex.\n" +
      "Icons: icon \"generic:database\", \"aws:lambda\", \"azure:sql-database\" (find_icons searches them); text sets the label under it.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: { type: "string", description: "The board's id from list_boards." },
        elements: {
          type: "array",
          maxItems: MAX_ADD,
          items: {
            type: "object",
            properties: {
              type: { type: "string", enum: ELEMENT_TYPES },
              ref: { type: "string", description: "A name for this element, to connect arrows to it in this call." },
              x: { type: "number", description: "Left edge. For arrows and lines, ignored when from/to are given." },
              y: { type: "number", description: "Top edge." },
              width: { type: "number" },
              height: { type: "number" },
              text: { type: "string", description: "Text inside a note or shape, the text of a text element, the label under an icon, or a label on an arrow." },
              role: { type: "string", description: "Notes only, for event storming: event, command, actor, aggregate, policy, read model, external system, hotspot, opportunity. Sets the standard colour, size and tilt." },
              color: { type: "string", description: "Fill for notes and shapes; colour of text, arrows and lines." },
              stroke: { type: "string", description: "Outline colour of a shape." },
              font_size: { type: "number", description: "Text size (default 20; 16 for labels)." },
              dashed: { type: "boolean", description: "Dashed outline or line." },
              icon: { type: "string", description: "For icons: set:id, e.g. generic:database, aws:lambda, azure:sql-database." },
              from: { description: "Arrows and lines: where it starts, an id or ref, or a point {x, y}.", anyOf: [{ type: "string" }, { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }] },
              to: { description: "Arrows and lines: where it ends, an id or ref, or a point {x, y}.", anyOf: [{ type: "string" }, { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }] },
              arrowhead: { type: "string", enum: ["end", "both", "none"], description: "Arrows only; default end." },
            },
            required: ["type"],
          },
        },
      },
      required: ["board_id", "elements"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "update_elements",
    title: "Change things on a board",
    description: "Move, resize, recolour or re-word elements by id (from get_board or add_elements). Moving a note or shape takes its text along, moving an icon takes its label, and connected arrows follow. Use x/y to move to a spot or dx/dy to move by an amount. Arrows themselves can only be re-worded or recoloured; to reconnect one, delete it and add a new one.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: { type: "string" },
        updates: {
          type: "array",
          maxItems: MAX_UPDATE,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              x: { type: "number" }, y: { type: "number" },
              dx: { type: "number" }, dy: { type: "number" },
              width: { type: "number" }, height: { type: "number" },
              text: { type: "string" },
              color: { type: "string", description: "Fill for notes and shapes; colour for text, arrows and lines." },
              stroke: { type: "string", description: "Outline colour of a shape." },
            },
            required: ["id"],
          },
        },
      },
      required: ["board_id", "updates"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "delete_elements",
    title: "Delete things from a board",
    description: "Delete elements by id. A note or shape's text and an icon's label go with it; arrows connected to it stay but come loose. People can undo it in the app with Ctrl+Z only for their own changes, so be sure first.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: { type: "string" },
        ids: { type: "array", items: { type: "string" }, maxItems: MAX_DELETE },
      },
      required: ["board_id", "ids"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "find_icons",
    title: "Find architecture icons",
    description: "Search the architecture icons (generic, aws, azure) by words like \"database\", \"queue\", \"load balancer\" or \"lambda\". Returns icon names to use with add_elements.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        set: { type: "string", enum: ["generic", "aws", "azure"], description: "Search one set only." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "export_board",
    title: "Export the event storming",
    description: "List a board's event storming stickies (domain events, commands, actors, aggregates, policies, read models, external systems, hotspots, opportunities) grouped by bounded context (the frame they sit in) and in timeline order, left to right, with dot votes. Markdown suits docs and tickets; json suits further processing.",
    inputSchema: {
      type: "object",
      properties: {
        board_id: { type: "string", description: "The board's id from list_boards (its exact name also works)." },
        format: { type: "string", enum: ["markdown", "json"], description: "markdown (default) or json." },
      },
      required: ["board_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const INSTRUCTIONS =
  "This is a shared whiteboard. You act as the person who connected you and can do only what they can. " +
  "Call list_boards, then get_board before drawing so new things go beside what's there. " +
  "For event storming, create_board can start from a template, and export_board turns the stickies into a list for docs or tickets. " +
  "Everyone looking at the board sees your changes live, so tell the person what you're about to change before big edits or deletes.";

// ---------- tool implementations ----------

function boardUrl(c, id) {
  return c.publicUrl + "/b/" + id;
}

async function resolveBoard(c, ref, needWrite) {
  const want = String(ref || "").trim();
  if (!want) throw new ToolError("board_id is required.");
  let acc = await c.boardAccess(c.env, c.email, want);
  if (!acc) {
    // Allow the board's exact name too.
    const r = await c.env.DB.prepare(
      "SELECT id FROM boards WHERE lower(name) = lower(?1) AND (owner = ?2 OR id IN " +
      "(SELECT board_id FROM board_members WHERE email = ?2 AND status = 'accepted')) LIMIT 2"
    ).bind(want, c.email).all();
    const rows = r.results || [];
    if (rows.length > 1) throw new ToolError("More than one board is called " + JSON.stringify(want) + "; use its id from list_boards.");
    if (rows.length === 1) acc = await c.boardAccess(c.env, c.email, rows[0].id);
  }
  if (!acc) throw new ToolError("No board " + JSON.stringify(want) + " that you can open. Use list_boards to see yours.");
  if (acc.status !== "accepted") {
    throw new ToolError("You've been invited to \"" + acc.row.name + "\" but haven't accepted yet. Accept the invite in the app first (" + c.publicUrl + ").");
  }
  if (needWrite && acc.role === "read") throw new ToolError("You can view \"" + acc.row.name + "\" but not edit it.");
  return acc;
}

async function loadRoom(c, id) {
  const r = await c.roomStub(c.env, id).fetch("https://room/scene?board=" + encodeURIComponent(id));
  if (!r.ok) throw new ToolError("Couldn't open that board just now.");
  return r.json();
}

async function loadScene(c, id) {
  const body = await loadRoom(c, id);
  const map = new Map();
  (body.elements || []).forEach(function (el) { if (el && el.id) map.set(el.id, el); });
  return map;
}

async function applyScene(c, id, elements) {
  if (!elements.length) return { accepted: 0, rejected: [] };
  const r = await c.roomStub(c.env, id).fetch("https://room/apply", {
    method: "POST",
    body: JSON.stringify({ board: id, by: c.email, elements: elements }),
  });
  const body = await r.json().catch(function () { return {}; });
  if (!r.ok) {
    if (body.error === "quota") throw new ToolError("The board owner's storage is full, so nothing was added.");
    if (body.error === "storage_full") throw new ToolError("The whiteboard's storage is full, so nothing was added.");
    if (body.error === "too_large") throw new ToolError("The board would be too big, so nothing was added.");
    throw new ToolError("Couldn't save the changes just now; nothing was changed.");
  }
  return body;
}

function conflictNote(res) {
  return res.rejected && res.rejected.length
    ? " " + res.rejected.length + " change(s) lost to someone's edit at the same moment; read the board again and retry those."
    : "";
}

async function toolListBoards(c) {
  const own = await c.env.DB.prepare(
    "SELECT id, name, updated_at FROM boards WHERE owner = ? ORDER BY updated_at DESC"
  ).bind(c.email).all();
  const shared = await c.env.DB.prepare(
    "SELECT b.id, b.name, b.updated_at, b.owner, m.role, m.status FROM board_members m JOIN boards b ON b.id = m.board_id " +
    "WHERE m.email = ? ORDER BY b.updated_at DESC"
  ).bind(c.email).all();
  const boards = (own.results || []).map(function (b) {
    return { id: b.id, name: b.name, role: "owner", updated_at: b.updated_at, url: boardUrl(c, b.id) };
  });
  const invites = [];
  (shared.results || []).forEach(function (b) {
    if (b.status !== "accepted") { invites.push({ name: b.name, owner: b.owner, role: b.role }); return; }
    boards.push({ id: b.id, name: b.name, role: b.role === "write" ? "write" : "read", owner: b.owner, updated_at: b.updated_at, url: boardUrl(c, b.id) });
  });
  const out = { you: c.email, boards: boards };
  if (invites.length) out.invites_to_accept_in_the_app = invites;
  return out;
}

async function toolCreateBoard(c, args) {
  const tpl = args.template === undefined || args.template === null ? "" : String(args.template);
  const b = await c.createBoard(c.env, c.email, args.name, tpl);
  if (b.error) {
    if (b.error === "bad_template") throw new ToolError("No template " + JSON.stringify(tpl) + ". Use one of: blank, " + TEMPLATES.map(function (t) { return t.id; }).join(", ") + ".");
    if (b.error === "board_limit") throw new ToolError("You already have the most boards allowed (" + b.limit + ").");
    if (b.error === "quota") throw new ToolError("Your storage is full.");
    throw new ToolError("The whiteboard's storage is full.");
  }
  const out = { id: b.id, name: b.name, url: boardUrl(c, b.id) };
  if (b.template) out.template = b.template;
  return out;
}

async function toolExportBoard(c, args) {
  const acc = await resolveBoard(c, args.board_id, false);
  const fmt = args.format === undefined || args.format === null ? "markdown" : String(args.format);
  if (fmt !== "markdown" && fmt !== "json") throw new ToolError("format must be markdown or json.");
  const body = await loadRoom(c, acc.row.id);
  const model = stormingModel(body.elements || [], body.votes || {});
  const when = new Date();
  if (fmt === "json") return toJson(model, acc.row.name, acc.row.id, when);
  return { board: { id: acc.row.id, name: acc.row.name, url: boardUrl(c, acc.row.id) }, markdown: toMarkdown(model, acc.row.name, when) };
}

async function toolGetBoard(c, args) {
  const acc = await resolveBoard(c, args.board_id, false);
  const scene = await loadScene(c, acc.row.id);
  const s = summarize(scene);
  const out = {
    board: { id: acc.row.id, name: acc.row.name, your_role: acc.role, url: boardUrl(c, acc.row.id) },
    count: s.elements.length,
    bounds: s.bounds,
    elements: s.elements.slice(0, MAX_LIST),
  };
  if (s.elements.length > MAX_LIST) out.truncated = true;
  return out;
}

async function toolAddElements(c, args) {
  const acc = await resolveBoard(c, args.board_id, true);
  const id = acc.row.id;
  const specs = Array.isArray(args.elements) ? args.elements : [];
  if (!specs.length) throw new ToolError("elements is empty.");
  if (specs.length > MAX_ADD) throw new ToolError("Add at most " + MAX_ADD + " elements per call.");
  const scene = await loadScene(c, id);
  const resolve = makeResolver(scene);

  let cursor = null;

  const created = [];        // new elements, in stacking order
  const fresh = new Map();   // id -> new element
  const touched = new Map(); // id -> changed copy of an existing element
  const refs = {};
  const results = new Array(specs.length);
  const files = new Map();   // fileId -> dataURL

  function add(el) { created.push(el); fresh.set(el.id, el); }
  function current(eid) { return fresh.get(eid) || touched.get(eid) || scene.get(eid); }
  // Things without a position go in a row to the right of everything so far.
  function startCursor() {
    let any = false, maxX = -Infinity, minY = Infinity;
    function see(el) {
      if (el.isDeleted) return;
      any = true;
      maxX = Math.max(maxX, el.x + el.width);
      minY = Math.min(minY, el.y);
    }
    scene.forEach(see);
    created.forEach(see);
    return any ? { x: Math.round(maxX + 120), y: Math.round(minY) } : { x: 0, y: 0 };
  }
  function place(spec, w, h) {
    let x = num(spec.x, "x", undefined), y = num(spec.y, "y", undefined);
    if ((x === undefined || y === undefined) && !cursor) cursor = startCursor();
    if (x === undefined) { x = cursor.x; cursor.x += w + 60; }
    if (y === undefined) y = cursor.y;
    return [x, y];
  }
  function remember(spec, i, el, kind) {
    if (spec.ref !== undefined && spec.ref !== null && spec.ref !== "") {
      const r = String(spec.ref);
      if (refs[r]) throw new ToolError("ref " + JSON.stringify(r) + " is used twice.");
      refs[r] = el.id;
    }
    results[i] = { id: el.id, type: kind };
    if (spec.ref) results[i].ref = String(spec.ref);
  }

  // Shapes first, so arrows in the same call can attach to them.
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i] || {};
    const t = String(s.type || "").toLowerCase();
    if (ELEMENT_TYPES.indexOf(t) === -1) throw new ToolError("Element " + (i + 1) + ": type must be one of " + ELEMENT_TYPES.join(", ") + ".");
    if (t === "arrow" || t === "line") continue;
    const text = cleanText(s.text);

    if (t === "note") {
      let fill = FILL.yellow, w = 200, h = 200, angle = 0, role = null;
      if (s.role) {
        role = stickyType(s.role);
        if (!role) throw new ToolError("Element " + (i + 1) + ": unknown role " + JSON.stringify(s.role) + ". Use one of: " + ROLE_IDS + ".");
        fill = role.fill; w = role.width; h = role.height; angle = role.angle || 0;
      }
      w = size(s.width, "width", w, 20);
      h = size(s.height, "height", h, 20);
      const p = place(s, w, h);
      const el = base("rectangle", p[0], p[1], w, h);
      Object.assign(el, {
        backgroundColor: pickColor(FILL, s.color, fill), fillStyle: "solid", strokeColor: "transparent",
        strokeWidth: 1, roughness: 0, roundness: { type: 3 }, angle: angle,
      });
      if (role) el.customData = { sticky: role.id };
      add(el);
      if (text) {
        const bt = boundText(el, text, size(s.font_size, "font_size", 20, 8), "#1e1e1e");
        bt.angle = angle;
        add(bt);
      }
      remember(s, i, el, "note");
    } else if (t === "rectangle" || t === "ellipse" || t === "diamond") {
      const w = size(s.width, "width", t === "rectangle" ? 200 : 180, 4);
      const h = size(s.height, "height", t === "rectangle" ? 100 : 120, 4);
      const p = place(s, w, h);
      const el = base(t, p[0], p[1], w, h);
      const fill = pickColor(FILL, s.color, "transparent");
      Object.assign(el, {
        backgroundColor: fill, strokeColor: pickColor(STROKE, s.stroke, "#1e1e1e"),
        strokeStyle: s.dashed ? "dashed" : "solid",
        roundness: t === "diamond" ? { type: 2 } : { type: 3 },
      });
      add(el);
      if (text) add(boundText(el, text, size(s.font_size, "font_size", 20, 8), "#1e1e1e"));
      remember(s, i, el, t);
    } else if (t === "text") {
      if (!text) throw new ToolError("Element " + (i + 1) + ": text needs text.");
      const fs = size(s.font_size, "font_size", 20, 8);
      const m = measure(text.split("\n"), fs);
      const p = place(s, m.width, m.height);
      const el = textElement(p[0], p[1], text, fs, 5, { color: pickColor(STROKE, s.color, "#1e1e1e") });
      add(el);
      remember(s, i, el, "text");
    } else if (t === "icon") {
      const ic = parseIcon(s.icon);
      const fileId = "wbshape-" + ic.set + "-" + ic.id;
      const info = await iconFile(ic.set, ic.id);
      files.set(fileId, info.dataURL);
      const sz = size(s.width, "width", ICON_SIZE, 16);
      const p = place(s, sz, sz);
      const img = base("image", p[0], p[1], sz, sz);
      const gid = newId();
      Object.assign(img, {
        strokeColor: "transparent", fileId: fileId, status: "saved", scale: [1, 1], crop: null, groupIds: [gid], roundness: null,
      });
      add(img);
      const label = text || info.title;
      if (label) {
        const lab = textElement(0, p[1] + sz + 6, label, 16, 6, { align: "center" });
        lab.x = p[0] + sz / 2 - lab.width / 2;
        lab.groupIds = [gid];
        add(lab);
      }
      remember(s, i, img, "icon");
    }
  }

  function endpoint(v, i, which) {
    if (v && typeof v === "object") {
      if (typeof v.x !== "number" || typeof v.y !== "number") throw new ToolError("Element " + (i + 1) + ": a point needs numbers x and y.");
      return { point: [num(v.x, which + ".x"), num(v.y, which + ".y")] };
    }
    if (typeof v !== "string" || !v) throw new ToolError("Element " + (i + 1) + ": an arrow needs " + which + " (an id, a ref, or a point {x, y}).");
    const eid = refs[v] || v;
    let el = fresh.get(eid);
    if (!el) {
      const ex = resolve(eid);
      if (!ex || ex.isDeleted) throw new ToolError("Element " + (i + 1) + ": nothing called " + JSON.stringify(v) + " to connect " + which + ".");
      el = ex;
    }
    if (el.type === "text" && el.containerId) el = current(el.containerId) || el;
    if (el.type === "arrow" || el.type === "line") throw new ToolError("Element " + (i + 1) + ": arrows can't connect to other arrows.");
    return { el: current(el.id) };
  }

  function attach(target, arrowId) {
    const entry = { type: "arrow", id: arrowId };
    if (fresh.has(target.id)) {
      target.boundElements = (target.boundElements || []).concat([entry]);
    } else {
      const cur = touched.get(target.id) || scene.get(target.id);
      touched.set(target.id, bump(cur, { boundElements: (cur.boundElements || []).concat([entry]) }));
    }
  }

  for (let i = 0; i < specs.length; i++) {
    const s = specs[i] || {};
    const t = String(s.type || "").toLowerCase();
    if (t !== "arrow" && t !== "line") continue;
    const a = endpoint(s.from, i, "from");
    const b = endpoint(s.to, i, "to");
    const ca = a.el ? box(a.el) : null;
    const cb = b.el ? box(b.el) : null;
    const pa = ca ? edgePoint(ca, cb ? cb.cx : b.point[0], cb ? cb.cy : b.point[1], 8) : a.point;
    const pb = cb ? edgePoint(cb, ca ? ca.cx : a.point[0], ca ? ca.cy : a.point[1], 8) : b.point;
    const el = base(t, 0, 0, 1, 1);
    setPoints(el, [pa, pb]);
    const head = s.arrowhead || "end";
    Object.assign(el, {
      strokeColor: pickColor(STROKE, s.color, "#1e1e1e"),
      strokeStyle: s.dashed ? "dashed" : "solid",
      roundness: t === "arrow" ? { type: 2 } : null,
      lastCommittedPoint: null,
      // Only arrows stay attached; a line is just drawn between the two.
      startBinding: t === "arrow" && a.el ? { elementId: a.el.id, focus: 0, gap: 8 } : null,
      endBinding: t === "arrow" && b.el ? { elementId: b.el.id, focus: 0, gap: 8 } : null,
      startArrowhead: t === "arrow" && head === "both" ? "arrow" : null,
      endArrowhead: t === "arrow" && head !== "none" ? "arrow" : null,
    });
    if (t === "arrow") el.elbowed = false;
    else el.polygon = false;
    if (t === "arrow" && a.el) attach(a.el, el.id);
    if (t === "arrow" && b.el && (!a.el || b.el.id !== a.el.id)) attach(b.el, el.id);
    add(el);
    const text = cleanText(s.text);
    if (text) add(boundText(el, text, size(s.font_size, "font_size", 16, 8), "#1e1e1e"));
    remember(s, i, el, t);
  }

  const idx = newIndexes(scene, created.length);
  created.forEach(function (el, k) { el.index = idx[k]; });

  if (files.size) await c.saveFiles(c.env, acc.row, files);
  const res = await applyScene(c, id, created.concat(Array.from(touched.values())));
  return {
    added: results.filter(Boolean),
    url: boardUrl(c, id),
    note: "Added " + results.filter(Boolean).length + " element(s)." + conflictNote(res),
  };
}

async function toolUpdateElements(c, args) {
  const acc = await resolveBoard(c, args.board_id, true);
  const id = acc.row.id;
  const ups = Array.isArray(args.updates) ? args.updates : [];
  if (!ups.length) throw new ToolError("updates is empty.");
  if (ups.length > MAX_UPDATE) throw new ToolError("Update at most " + MAX_UPDATE + " elements per call.");
  const scene = await loadScene(c, id);
  const resolve = makeResolver(scene);
  const changed = new Map();
  const created = [];
  const moved = new Set();
  const missing = [];
  function cur(eid) { return changed.get(eid) || scene.get(eid); }
  function put(el) { changed.set(el.id, el); }

  for (let i = 0; i < ups.length; i++) {
    const u = ups[i] || {};
    const found = resolve(String(u.id || ""));
    if (!found || found.isDeleted) { missing.push(String(u.id || "")); continue; }
    const el = cur(found.id);
    const linear = el.type === "arrow" || el.type === "line";
    const hasMove = u.x !== undefined || u.y !== undefined || u.dx !== undefined || u.dy !== undefined;
    if (linear && (hasMove || u.width !== undefined || u.height !== undefined)) {
      throw new ToolError("Arrows and lines follow what they connect and can't be moved on their own. Delete " + el.id + " and add a new one instead.");
    }
    let dx = num(u.dx, "dx", 0), dy = num(u.dy, "dy", 0);
    if (u.x !== undefined) dx = num(u.x, "x") - el.x;
    if (u.y !== undefined) dy = num(u.y, "y") - el.y;
    const patch = { x: el.x + dx, y: el.y + dy };
    if (u.width !== undefined) patch.width = size(u.width, "width", undefined, 4);
    if (u.height !== undefined) patch.height = size(u.height, "height", undefined, 4);
    if (el.type === "image" && patch.width !== undefined && patch.height === undefined) patch.height = patch.width;
    if (u.color !== undefined) {
      if (el.type === "text" || linear) patch.strokeColor = pickColor(STROKE, u.color);
      else if (el.type !== "image") patch.backgroundColor = pickColor(FILL, u.color);
    }
    if (u.stroke !== undefined && !linear && el.type !== "text" && el.type !== "image") patch.strokeColor = pickColor(STROKE, u.stroke);
    const next = bump(el, linear ? { strokeColor: patch.strokeColor || el.strokeColor } : patch);
    put(next);
    if (!linear && (dx || dy || u.width !== undefined || u.height !== undefined)) moved.add(next.id);

    const text = u.text !== undefined ? cleanText(u.text) : undefined;
    if (el.type === "text") {
      if (text !== undefined) {
        const m = measure(text.split("\n"), next.fontSize);
        Object.assign(next, { text: text, originalText: text, width: m.width, height: m.height });
      }
    } else if (el.type === "image") {
      const lab = iconLabelOf(scene, el);
      if (lab) {
        const l = bump(cur(lab.id));
        if (text !== undefined) {
          const m = measure(text.split("\n"), l.fontSize);
          Object.assign(l, { text: text, originalText: text, width: m.width, height: m.height });
        }
        l.x = next.x + next.width / 2 - l.width / 2;
        l.y = next.y + next.height + 6;
        put(l);
      } else if (text) {
        const l = textElement(0, next.y + next.height + 6, text, 16, 6, { align: "center" });
        l.x = next.x + next.width / 2 - l.width / 2;
        let gid = next.groupIds && next.groupIds[0];
        if (!gid) { gid = newId(); next.groupIds = [gid]; }
        l.groupIds = [gid];
        created.push(l);
      }
    } else {
      // Notes, shapes, arrows and lines: their text is bound to them.
      const bt = boundTextOf(scene, el);
      if (bt) {
        const t = bump(cur(bt.id));
        if (text !== undefined) { t.originalText = text; t.text = text; }
        if (text === "") t.isDeleted = true;
        else layoutBound(next, t);
        put(t);
      } else if (text) {
        const t = boundText(next, text, linear ? 16 : 20, "#1e1e1e");
        created.push(t);
      }
    }
  }

  // Connected arrows follow anything that moved, and their labels with them.
  if (moved.size) {
    const all = Array.from(scene.values());
    all.forEach(function (a) {
      if (a.isDeleted || a.type !== "arrow" || a.elbowed) return;
      const s = a.startBinding && moved.has(a.startBinding.elementId);
      const e = a.endBinding && moved.has(a.endBinding.elementId);
      if (!s && !e) return;
      const next = reroute(bump(cur(a.id)), cur);
      put(next);
      const bt = boundTextOf(scene, a);
      if (bt) put(layoutBound(next, bump(cur(bt.id)))[1]);
    });
  }

  const idx = newIndexes(scene, created.length);
  created.forEach(function (el, k) { el.index = idx[k]; });
  const res = await applyScene(c, id, Array.from(changed.values()).concat(created));
  const n = ups.length - missing.length;
  const out = { updated: n, url: boardUrl(c, id), note: "Updated " + n + " element(s)." + conflictNote(res) };
  if (missing.length) out.not_found = missing;
  return out;
}

async function toolDeleteElements(c, args) {
  const acc = await resolveBoard(c, args.board_id, true);
  const id = acc.row.id;
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
  if (!ids.length) throw new ToolError("ids is empty.");
  if (ids.length > MAX_DELETE) throw new ToolError("Delete at most " + MAX_DELETE + " elements per call.");
  const scene = await loadScene(c, id);
  const resolve = makeResolver(scene);
  const changed = new Map();
  const gone = new Set();
  const missing = [];
  function cur(eid) { return changed.get(eid) || scene.get(eid); }
  function kill(eid) {
    const el = cur(eid);
    if (!el || el.isDeleted || gone.has(eid)) return;
    gone.add(eid);
    changed.set(eid, bump(el, { isDeleted: true }));
  }

  ids.forEach(function (raw) {
    const el = resolve(raw);
    if (!el || el.isDeleted) { missing.push(raw); return; }
    kill(el.id);
    const bt = boundTextOf(scene, el);
    if (bt) kill(bt.id);
    if (el.type === "image") {
      const lab = iconLabelOf(scene, el);
      if (lab) kill(lab.id);
    }
  });

  // Loosen arrows from deleted things, and drop deleted arrows from what they joined.
  scene.forEach(function (el) {
    if (el.isDeleted || gone.has(el.id)) return;
    if (el.type === "arrow" || el.type === "line") {
      const s = el.startBinding && gone.has(el.startBinding.elementId);
      const e = el.endBinding && gone.has(el.endBinding.elementId);
      if (s || e) {
        const patch = {};
        if (s) patch.startBinding = null;
        if (e) patch.endBinding = null;
        changed.set(el.id, bump(cur(el.id), patch));
      }
    } else if (el.boundElements && el.boundElements.some(function (b) { return gone.has(b.id); })) {
      changed.set(el.id, bump(cur(el.id), {
        boundElements: el.boundElements.filter(function (b) { return !gone.has(b.id); }),
      }));
    }
  });

  const res = await applyScene(c, id, Array.from(changed.values()));
  const n = ids.length - missing.length;
  const out = { deleted: n, url: boardUrl(c, id), note: "Deleted " + n + " element(s)." + conflictNote(res) };
  if (missing.length) out.not_found = missing;
  return out;
}

async function toolFindIcons(c, args) {
  const q = String(args.query || "").trim().toLowerCase();
  if (!q) throw new ToolError("query is empty.");
  const sets = args.set ? [String(args.set)] : ["generic", "aws", "azure"];
  const words = q.split(/[\s_-]+/).filter(Boolean);
  const icons = await allIcons(sets);
  const scored = [];
  icons.forEach(function (ic) {
    const id = ic.icon.slice(ic.icon.indexOf(":") + 1);
    const hay = (id + " " + ic.title + " " + ic.category).toLowerCase();
    if (!words.every(function (w) { return hay.indexOf(w) !== -1; })) return;
    let score = 0;
    if (id === q.replace(/\s+/g, "-") || ic.title.toLowerCase() === q) score += 10;
    if (ic.title.toLowerCase().indexOf(q) !== -1) score += 4;
    if (ic.icon.indexOf("generic:") === 0) score += 1;
    score -= ic.title.length / 100;
    scored.push([score, ic]);
  });
  scored.sort(function (a, b) { return b[0] - a[0]; });
  return { icons: scored.slice(0, 25).map(function (s) { return s[1]; }), matches: scored.length };
}

const HANDLERS = {
  list_boards: toolListBoards,
  create_board: toolCreateBoard,
  get_board: toolGetBoard,
  add_elements: toolAddElements,
  update_elements: toolUpdateElements,
  delete_elements: toolDeleteElements,
  find_icons: toolFindIcons,
  export_board: toolExportBoard,
};

// ---------- JSON-RPC over HTTP ----------

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id: id, result: result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code: code, message: message } };
}

async function handleOne(c, msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(msg && msg.id, -32600, "Invalid request");
  }
  const isNotification = msg.id === undefined || msg.id === null;
  if (isNotification) return null;
  const p = msg.params || {};
  if (msg.method === "initialize") {
    const asked = String(p.protocolVersion || "");
    return rpcResult(msg.id, {
      protocolVersion: PROTOCOL_VERSIONS.indexOf(asked) !== -1 ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "whiteboard", title: "Whiteboard", version: "1.0.0" },
      instructions: INSTRUCTIONS,
    });
  }
  if (msg.method === "ping") return rpcResult(msg.id, {});
  if (msg.method === "tools/list") return rpcResult(msg.id, { tools: TOOLS });
  if (msg.method === "tools/call") {
    const fn = HANDLERS[p.name];
    if (!fn) return rpcError(msg.id, -32602, "Unknown tool: " + String(p.name));
    try {
      const out = await fn(c, p.arguments || {});
      return rpcResult(msg.id, { content: [{ type: "text", text: JSON.stringify(out) }] });
    } catch (e) {
      if (e instanceof ToolError) return rpcResult(msg.id, { content: [{ type: "text", text: e.message }], isError: true });
      return rpcResult(msg.id, { content: [{ type: "text", text: "Something went wrong on the whiteboard server: " + (e && e.message ? e.message : "error") }], isError: true });
    }
  }
  if (msg.method === "resources/list") return rpcResult(msg.id, { resources: [] });
  if (msg.method === "prompts/list") return rpcResult(msg.id, { prompts: [] });
  return rpcError(msg.id, -32601, "Method not found: " + msg.method);
}

function rpcResponse(body, status) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status: status || 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// deps: { boardAccess, roomStub, createBoard, saveFiles, isAllowed }
export async function handleMcp(request, env, email, deps) {
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }
  if (!email || !deps.isAllowed(env, email)) {
    return rpcResponse(rpcError(null, -32001, "This account can no longer use the whiteboard."), 403);
  }
  const raw = await request.text();
  if (raw.length > 2000000) return rpcResponse(rpcError(null, -32600, "Request too large"), 413);
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return rpcResponse(rpcError(null, -32700, "Parse error"), 400); }
  const c = Object.assign({ env: env, email: email, publicUrl: String(env.PUBLIC_URL || new URL(request.url).origin).replace(/\/+$/, "") }, deps);
  if (Array.isArray(msg)) {
    if (!msg.length) return rpcResponse(rpcError(null, -32600, "Empty batch"), 400);
    const out = [];
    for (let i = 0; i < msg.length && i < 20; i++) {
      const r = await handleOne(c, msg[i]);
      if (r) out.push(r);
    }
    return out.length ? rpcResponse(out) : new Response(null, { status: 202 });
  }
  const r = await handleOne(c, msg);
  return r ? rpcResponse(r) : new Response(null, { status: 202 });
}
