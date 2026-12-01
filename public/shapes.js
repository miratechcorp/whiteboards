// Architecture shapes panel.
// Three sets: platform-agnostic icons drawn here, and the official AWS and
// Azure architecture icon sets. The official icons are loaded unmodified from
// the @squinch/pack-aws and @squinch/pack-azure npm packages (byte-for-byte
// copies of Amazon's and Microsoft's downloads) through the jsDelivr CDN.
// Their terms allow them in architecture diagrams but forbid altering them,
// so they are placed as-is, never recoloured or edited.
// No template literals on purpose (see worker/index.js).
import React from "react";
import { CaptureUpdateAction, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import { COLORS, GENERIC, genericSvg } from "./shapes-data.js";
import { STICKY_TYPES } from "./stickies.js";

const h = React.createElement;
const useState = React.useState;
const useEffect = React.useEffect;

export const PACKS = {
  aws: {
    label: "AWS",
    base: "https://cdn.jsdelivr.net/npm/@squinch/pack-aws@0.24.0/",
    credit: "AWS Architecture Icons (release 04302026) © Amazon Web Services, CC BY-ND 2.0. Placed unmodified.",
    common: ["ec2", "lambda", "elastic-container-service", "elastic-kubernetes-service", "fargate",
      "rds", "aurora", "dynamodb", "elasticache", "simple-storage-service", "simple-queue-service",
      "simple-notification-service", "eventbridge", "kinesis-data-streams", "managed-streaming-for-apache-kafka",
      "mq", "api-gateway", "elastic-load-balancing", "cloudfront", "route-53", "virtual-private-cloud-vpc",
      "waf", "identity-and-access-management", "cognito", "secrets-manager", "cloudwatch", "step-functions",
      "opensearch-service", "redshift"],
  },
  azure: {
    label: "Azure",
    base: "https://cdn.jsdelivr.net/npm/@squinch/pack-azure@0.24.0/",
    credit: "Azure Architecture Icons (V24) © Microsoft, used as Microsoft permits for architecture diagrams. Placed unmodified.",
    common: ["virtual-machine", "app-services", "function-apps", "kubernetes-services", "container-instances",
      "container-apps-environments", "sql-database", "azure-database-postgresql-server", "azure-cosmos-db",
      "azure-managed-redis", "storage-accounts", "azure-service-bus", "event-hubs", "event-grid-topics",
      "logic-apps", "api-management-services", "load-balancers", "application-gateways",
      "front-door-and-cdn-profiles", "dns-zones", "virtual-networks", "firewalls", "key-vaults",
      "entra-managed-identities", "monitor", "application-insights", "users"],
  },
};

// ---------- platform-agnostic icons ----------

function svgDataUrl(svg) {
  return "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
}

const GENERIC_ITEMS = GENERIC.map(function (e) {
  const svg = genericSvg(e);
  return { set: "generic", id: e[0], title: e[1], category: e[2], src: svgDataUrl(svg), dataURL: svgDataUrl(svg) };
});

// ---------- catalog loading ----------

const catalogCache = {};

function loadPack(key) {
  if (catalogCache[key]) return catalogCache[key];
  const pack = PACKS[key];
  catalogCache[key] = fetch(pack.base + "pack.json").then(function (r) {
    if (!r.ok) throw new Error("pack " + r.status);
    return r.json();
  }).then(function (j) {
    return Object.keys(j.icons).map(function (id) {
      const ic = j.icons[id];
      return { set: key, id: id, title: ic.title, category: ic.category, src: pack.base + "icons/" + ic.file };
    });
  }).catch(function (e) {
    delete catalogCache[key];
    throw e;
  });
  return catalogCache[key];
}

function blobToDataUrl(blob) {
  return new Promise(function (resolve, reject) {
    const fr = new FileReader();
    fr.onload = function () { resolve(fr.result); };
    fr.onerror = function () { reject(fr.error); };
    fr.readAsDataURL(blob);
  });
}

async function itemDataUrl(item) {
  if (item.dataURL) return item.dataURL;
  const r = await fetch(item.src);
  if (!r.ok) throw new Error("icon " + r.status);
  const blob = await r.blob();
  // Keep the bytes exactly as published; only label the type so the board treats it as SVG.
  return blobToDataUrl(new Blob([blob], { type: "image/svg+xml" }));
}

// Find an empty spot near (cx, cy) so new shapes don't land on top of each other.
// w and h are the footprint to keep clear; the default fits an icon and its label.
function findSpot(ex, cx, cy, w, h) {
  const hw = (w || 120) / 2, hh = (h || 104) / 2;
  const stepX = (w || 120) + 20, stepY = (h || 104) + 26;
  const boxes = ex.getSceneElements().map(function (el) {
    const x2 = el.x + el.width, y2 = el.y + el.height;
    return [Math.min(el.x, x2), Math.min(el.y, y2), Math.max(el.x, x2), Math.max(el.y, y2)];
  });
  function free(x, y) {
    const l = x - hw, t = y - hh, r = x + hw, b = y + hh;
    return !boxes.some(function (bx) { return bx[0] < r && bx[2] > l && bx[1] < b && bx[3] > t; });
  }
  const spots = [];
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -6; dx <= 6; dx++) spots.push([dx, dy]);
  }
  spots.sort(function (p, q) {
    const dp = p[0] * p[0] + p[1] * p[1] * 1.3, dq = q[0] * q[0] + q[1] * q[1] * 1.3;
    return dp !== dq ? dp - dq : q[0] - p[0];
  });
  for (let i = 0; i < spots.length; i++) {
    const x = cx + spots[i][0] * stepX, y = cy + spots[i][1] * stepY;
    if (free(x, y)) return { x: x, y: y };
  }
  return { x: cx, y: cy };
}

function randomId() {
  return Math.random().toString(36).slice(2, 12);
}

// Put an icon with an editable label under it on the board, grouped together.
// point is in scene coordinates; when missing, the middle of the view is used.
export async function insertShape(ex, item, point) {
  if (item.sticky) return insertSticky(ex, item.sticky, point);
  if (item.legend) return insertLegend(ex, point);
  const dataURL = await itemDataUrl(item);
  const fileId = "wbshape-" + item.set + "-" + item.id;
  ex.addFiles([{ id: fileId, dataURL: dataURL, mimeType: "image/svg+xml", created: Date.now() }]);
  const a = ex.getAppState();
  let cx, cy;
  if (point) {
    cx = point.x; cy = point.y;
  } else {
    const z = a.zoom.value;
    const spot = findSpot(ex, -a.scrollX + a.width / 2 / z, -a.scrollY + a.height / 2 / z);
    cx = spot.x; cy = spot.y;
  }
  const size = 64;
  await fontReady("16px Nunito");
  const els = convertToExcalidrawElements([
    { type: "image", fileId: fileId, x: cx - size / 2, y: cy - size / 2, width: size, height: size },
    { type: "text", x: cx, y: cy + size / 2 + 6, text: item.title, fontSize: 16, fontFamily: 6, textAlign: "center", strokeColor: "#1e1e1e" },
  ]);
  const gid = randomId();
  const out = els.map(function (el) {
    const copy = fitText(Object.assign({}, el, { groupIds: [gid] }));
    if (copy.type === "image") copy.status = "saved";
    if (copy.type === "text") copy.x = cx - copy.width / 2;
    return copy;
  });
  const sel = {};
  out.forEach(function (el) { sel[el.id] = true; });
  const groups = {};
  groups[gid] = true;
  ex.updateScene({
    elements: ex.getSceneElementsIncludingDeleted().concat(out),
    appState: { selectedElementIds: sel, selectedGroupIds: groups },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}


// ---------- event storming stickies ----------

function viewCentre(ex) {
  const a = ex.getAppState();
  const z = a.zoom.value;
  return { x: -a.scrollX + a.width / 2 / z, y: -a.scrollY + a.height / 2 / z };
}

function addAndSelect(ex, out, gid) {
  const sel = {};
  out.forEach(function (el) { if (!el.containerId) sel[el.id] = true; });
  const groups = {};
  if (gid) groups[gid] = true;
  ex.updateScene({
    elements: ex.getSceneElementsIncludingDeleted().concat(out),
    appState: { selectedElementIds: sel, selectedGroupIds: groups },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
}

// One sticky: a filled card with its type's name written on it, ready to edit
// (double-click it, or press Enter while it's selected).
export function insertSticky(ex, type, point) {
  let c = point;
  if (!c) {
    const v = viewCentre(ex);
    c = findSpot(ex, v.x, v.y, type.width, type.height);
  }
  const els = convertToExcalidrawElements([{
    type: "rectangle", x: c.x - type.width / 2, y: c.y - type.height / 2, width: type.width, height: type.height,
    backgroundColor: type.fill, fillStyle: "solid", strokeColor: "transparent", strokeWidth: 1,
    roughness: 0, roundness: { type: 3 },
    label: { text: type.name, fontSize: 20, fontFamily: 5, strokeColor: "#1e1e1e" },
  }]);
  const out = els.map(function (el) {
    const copy = Object.assign({}, el, { angle: type.angle || 0 });
    if (!copy.containerId) copy.customData = Object.assign({}, copy.customData, { sticky: type.id });
    return copy;
  });
  addAndSelect(ex, out, null);
}

// Text widths are worked out when the elements are made, so wait for the font
// first (or a line comes out clipped), then measure each line ourselves and
// keep the larger width, with a little room to spare.
async function fontReady(spec) {
  try { if (document.fonts) await document.fonts.load(spec); } catch (e) { /* measure with what we have */ }
}
let measureCtx = null;
function measureText(text, fontSize) {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  measureCtx.font = fontSize + "px Nunito, Segoe UI Emoji, sans-serif";
  return Math.ceil(measureCtx.measureText(text).width * 1.08) + 4;
}
function fitText(el) {
  if (el.type !== "text" || el.containerId) return el;
  const w = measureText(el.text, el.fontSize);
  return w > el.width ? Object.assign({}, el, { width: w }) : el;
}

// A legend: each type's colour, name and what it's for, grouped so it moves as one.
export async function insertLegend(ex, point) {
  await fontReady("20px Nunito");
  await fontReady("16px Nunito");
  const rowH = 44, sw = 30;
  const lineW = STICKY_TYPES.reduce(function (m, t) { return Math.max(m, measureText(t.name + ": " + t.meaning, 16)); },
    measureText("Event storming legend", 20));
  const width = Math.max(560, 16 + sw + 12 + lineW + 20);
  const height = 56 + STICKY_TYPES.length * rowH;
  let c = point;
  if (!c) {
    const v = viewCentre(ex);
    c = findSpot(ex, v.x, v.y, width, height);
  }
  const x0 = c.x - width / 2, y0 = c.y - height / 2;
  const skel = [
    { type: "rectangle", x: x0, y: y0, width: width, height: height, backgroundColor: "#ffffff", fillStyle: "solid",
      strokeColor: "#ced4da", strokeWidth: 1, roughness: 0, roundness: { type: 3 } },
    { type: "text", x: x0 + 16, y: y0 + 14, text: "Event storming legend", fontSize: 20, fontFamily: 6, strokeColor: "#1e1e1e" },
  ];
  STICKY_TYPES.forEach(function (t, i) {
    const y = y0 + 52 + i * rowH;
    skel.push({ type: "rectangle", x: x0 + 16, y: y, width: sw, height: sw, angle: t.angle || 0,
      backgroundColor: t.fill, fillStyle: "solid", strokeColor: "transparent", strokeWidth: 1, roughness: 0, roundness: { type: 3 } });
    skel.push({ type: "text", x: x0 + 16 + sw + 12, y: y + 5, text: t.name + ": " + t.meaning, fontSize: 16, fontFamily: 6, strokeColor: "#1e1e1e" });
  });
  const gid = randomId();
  const els = convertToExcalidrawElements(skel);
  let k = 0;
  const out = els.map(function (el) {
    const copy = fitText(Object.assign({}, el, { groupIds: [gid] }));
    // Keep each swatch's tilt (hotspots and opportunities sit askew).
    if (copy.type === "rectangle" && k > 0) copy.angle = STICKY_TYPES[k - 1].angle || 0;
    if (copy.type === "rectangle") k++;
    return copy;
  });
  addAndSelect(ex, out, gid);
}

export const STICKY_ITEMS = STICKY_TYPES.map(function (t) {
  return { set: "sticky", id: t.id, title: t.name, sticky: t };
});
const LEGEND_ITEM = { set: "sticky", id: "legend", title: "Event storming legend", legend: true };

// ---------- panel ----------

export const DRAG_TYPE = "application/x-whiteboard-shape";
const dragItems = {};

export function draggedItem(dt) {
  const key = dt.getData(DRAG_TYPE);
  return key ? dragItems[key] : null;
}

function Tile(props) {
  const item = props.item;
  const key = item.set + ":" + item.id;
  dragItems[key] = item;
  return h("button", {
    className: "shape-tile",
    title: item.title + " (click or drag onto the board)",
    draggable: true,
    onDragStart: function (ev) {
      ev.dataTransfer.setData(DRAG_TYPE, key);
      ev.dataTransfer.effectAllowed = "copy";
    },
    onClick: function () { props.onPick(item); },
  },
    h("img", { src: item.src, alt: "", loading: "lazy", draggable: false }),
    h("span", null, item.title)
  );
}

function StickyRow(props) {
  const item = props.item;
  const t = item.sticky;
  const key = "sticky:" + item.id;
  dragItems[key] = item;
  return h("button", {
    className: "sticky-row",
    title: t.name + ": " + t.meaning + " For example: " + t.example + ". Click or drag onto the board.",
    draggable: true,
    onDragStart: function (ev) {
      ev.dataTransfer.setData(DRAG_TYPE, key);
      ev.dataTransfer.effectAllowed = "copy";
    },
    onClick: function () { props.onPick(item); },
  },
    h("span", { className: "sticky-swatch", style: { background: t.fill, transform: "rotate(" + (t.angle || 0) + "rad)" } }),
    h("span", { className: "sticky-text" },
      h("strong", null, t.name),
      h("span", null, t.meaning)
    )
  );
}

function StickiesBody(props) {
  const q = props.query.trim().toLowerCase();
  const items = q
    ? STICKY_ITEMS.filter(function (it) {
        const t = it.sticky;
        const hay = (t.name + " " + t.meaning + " " + t.aliases.join(" ")).toLowerCase();
        return q.split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
      })
    : STICKY_ITEMS;
  if (!items.length) return h("div", { className: "shape-msg" }, "No sticky notes match “", props.query, "”.");
  return h("div", { className: "sticky-list" },
    items.map(function (it) { return h(StickyRow, { key: it.id, item: it, onPick: props.onPick }); }),
    h("button", { className: "btn sticky-legend-btn", onClick: function () { props.onPick(LEGEND_ITEM); } }, "Put a legend on the board"),
    h("div", { className: "shape-credit" }, "Colours follow the usual EventStorming conventions. Double-click a sticky, or select it and press Enter, to write on it.")
  );
}

function groupByCategory(items) {
  const order = [];
  const map = {};
  items.forEach(function (it) {
    if (!map[it.category]) { map[it.category] = []; order.push(it.category); }
    map[it.category].push(it);
  });
  order.sort();
  return order.map(function (c) { return [c, map[c]]; });
}

export function ShapesPanel(props) {
  const [tab, setTab] = useState(localStorage.getItem("wb.shapesTab") || "stickies");
  const [query, setQuery] = useState("");
  const [packs, setPacks] = useState({});
  const [failed, setFailed] = useState({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(function () {
    localStorage.setItem("wb.shapesTab", tab);
    if (tab === "generic" || tab === "stickies" || packs[tab]) return;
    let live = true;
    setFailed(function (f) { const n = Object.assign({}, f); delete n[tab]; return n; });
    loadPack(tab).then(function (items) {
      if (!live) return;
      setPacks(function (p) { const n = Object.assign({}, p); n[tab] = items; return n; });
    }).catch(function () {
      if (!live) return;
      setFailed(function (f) { const n = Object.assign({}, f); n[tab] = true; return n; });
    });
    return function () { live = false; };
  }, [tab, packs]);

  async function pick(item) {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      await props.onPick(item);
    } catch (e) {
      setNote(item.sticky || item.legend ? "Couldn’t add that to the board." : "Couldn’t load that icon. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const all = tab === "generic" ? GENERIC_ITEMS : packs[tab];
  const q = query.trim().toLowerCase();
  let body;
  if (tab === "stickies") {
    body = h(StickiesBody, { query: query, onPick: pick });
  } else if (!all) {
    body = failed[tab]
      ? h("div", { className: "shape-msg" }, "Couldn’t load the ", PACKS[tab].label, " icons. ",
          h("button", { className: "linkish", onClick: function () { setFailed({}); setPacks(Object.assign({}, packs)); } }, "Try again"))
      : h("div", { className: "shape-msg" }, "Loading ", PACKS[tab].label, " icons…");
  } else {
    let sections;
    if (q) {
      const words = q.split(/\s+/);
      const hits = all.filter(function (it) {
        const hay = (it.title + " " + it.id + " " + it.category).toLowerCase();
        return words.every(function (w) { return hay.indexOf(w) !== -1; });
      });
      sections = hits.length ? [["Results", hits]] : [];
    } else if (tab === "generic") {
      sections = Object.keys(COLORS).map(function (c) {
        return [c, all.filter(function (it) { return it.category === c; })];
      });
    } else {
      const byId = {};
      all.forEach(function (it) { byId[it.id] = it; });
      const common = PACKS[tab].common.map(function (id) { return byId[id]; }).filter(Boolean);
      sections = [["Common", common]].concat(groupByCategory(all));
    }
    body = sections.length
      ? sections.map(function (s) {
          return h("section", { key: s[0], className: "shape-section" },
            h("h4", null, s[0]),
            h("div", { className: "shape-grid" },
              s[1].map(function (it) { return h(Tile, { key: it.set + ":" + it.id, item: it, onPick: pick }); })
            )
          );
        })
      : h("div", { className: "shape-msg" }, "No shapes match “", query, "”.");
  }

  return h("div", { className: "shapes-panel" },
    h("div", { className: "shape-tabs", role: "tablist" },
      [["stickies", "Stickies"], ["generic", "General"], ["aws", "AWS"], ["azure", "Azure"]].map(function (t) {
        return h("button", {
          key: t[0], role: "tab", "aria-selected": tab === t[0],
          className: "shape-tab" + (tab === t[0] ? " on" : ""),
          onClick: function () { setTab(t[0]); },
        }, t[1]);
      })
    ),
    h("input", {
      className: "shape-search", type: "search", placeholder: "Search shapes", value: query,
      onChange: function (ev) { setQuery(ev.target.value); },
    }),
    note ? h("div", { className: "shape-msg bad" }, note) : null,
    h("div", { className: "shape-body" }, body),
    PACKS[tab] ? h("div", { className: "shape-credit" }, PACKS[tab].credit) : null
  );
}
