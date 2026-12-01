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
// Each is a coloured rounded tile with a white line drawing, so it reads in
// both light and dark mode.

const COLORS = {
  Compute: "#4263eb",
  Data: "#2f9e44",
  Messaging: "#e8590c",
  Networking: "#7048e8",
  Security: "#e03131",
  Clients: "#495057",
  Operations: "#0c8599",
};

const GENERIC = [
  ["server", "App server", "Compute",
    '<rect x="16" y="14" width="32" height="14" rx="3"/><rect x="16" y="36" width="32" height="14" rx="3"/>' +
    '<path d="M30 21h12M30 43h12"/><circle cx="22" cy="21" r="1.6" fill="#fff"/><circle cx="22" cy="43" r="1.6" fill="#fff"/>'],
  ["web-server", "Web server", "Compute",
    '<rect x="13" y="16" width="38" height="32" rx="3"/><path d="M13 24h38"/>' +
    '<path d="M27 31l-5 5 5 5M37 31l5 5-5 5"/>'],
  ["function", "Function", "Compute",
    '<path d="M21 15h6l15 35h4M30 30L20 50"/>'],
  ["container", "Container", "Compute",
    '<path d="M32 12l18 10v20L32 52 14 42V22z"/><path d="M14 22l18 10 18-10M32 32v20"/>'],
  ["cluster", "Cluster", "Compute",
    '<circle cx="32" cy="32" r="20" stroke-dasharray="4 4"/><rect x="21" y="21" width="9" height="9" rx="1.5"/>' +
    '<rect x="34" y="21" width="9" height="9" rx="1.5"/><rect x="27.5" y="34" width="9" height="9" rx="1.5"/>'],
  ["worker", "Background worker", "Compute",
    '<circle cx="32" cy="32" r="7"/><circle cx="32" cy="32" r="15" stroke-width="7" stroke-dasharray="5 4.4"/>'],
  ["microservice", "Microservice", "Compute",
    '<path d="M32 13l16.5 9.5v19L32 51 15.5 41.5v-19z"/><circle cx="32" cy="32" r="5"/>'],
  ["database", "Database", "Data",
    '<ellipse cx="32" cy="19" rx="14" ry="5"/><path d="M18 19v26c0 2.8 6.3 5 14 5s14-2.2 14-5V19"/>' +
    '<path d="M18 32c0 2.8 6.3 5 14 5s14-2.2 14-5"/>'],
  ["cache", "Cache", "Data",
    '<path d="M35 11L20 35h11l-3 18 16-26H33z" fill="#fff"/>'],
  ["object-storage", "Object storage", "Data",
    '<ellipse cx="32" cy="20" rx="16" ry="4.5"/><path d="M16 20l4 27c.5 2.5 5.5 4 12 4s11.5-1.5 12-4l4-27"/>'],
  ["file-storage", "File storage", "Data",
    '<path d="M13 21v24h38V25H31l-4-4z"/>'],
  ["data-warehouse", "Data warehouse", "Data",
    '<ellipse cx="32" cy="17" rx="14" ry="4.5"/><path d="M18 17v8c0 2.5 6.3 4.5 14 4.5s14-2 14-4.5v-8"/>' +
    '<path d="M18 25v9c0 2.5 6.3 4.5 14 4.5s14-2 14-4.5v-9M18 34v9c0 2.5 6.3 4.5 14 4.5s14-2 14-4.5v-9"/>'],
  ["search", "Search index", "Data",
    '<circle cx="28" cy="28" r="11"/><path d="M36 36l12 12"/>'],
  ["queue", "Message queue", "Messaging",
    '<rect x="10" y="23" width="44" height="18" rx="9"/><path d="M22 27v10M30 27v10M38 27v10"/><path d="M46 29l3 3-3 3"/>'],
  ["topic", "Pub/sub topic", "Messaging",
    '<circle cx="32" cy="32" r="6"/><circle cx="16" cy="16" r="3.5"/><circle cx="48" cy="16" r="3.5"/>' +
    '<circle cx="16" cy="48" r="3.5"/><circle cx="48" cy="48" r="3.5"/>' +
    '<path d="M27.5 27.5l-9-9M36.5 27.5l9-9M27.5 36.5l-9 9M36.5 36.5l9 9"/>'],
  ["stream", "Event stream", "Messaging",
    '<path d="M12 22c5-6 10-6 15 0s10 6 15 0 7-4 10-2M12 32c5-6 10-6 15 0s10 6 15 0 7-4 10-2M12 42c5-6 10-6 15 0s10 6 15 0 7-4 10-2"/>'],
  ["email", "Email / notification", "Messaging",
    '<rect x="12" y="18" width="40" height="28" rx="3"/><path d="M13 20l19 14 19-14"/>'],
  ["load-balancer", "Load balancer", "Networking",
    '<circle cx="32" cy="18" r="6"/><circle cx="16" cy="47" r="4"/><circle cx="32" cy="47" r="4"/><circle cx="48" cy="47" r="4"/>' +
    '<path d="M29 23.5L18 43M32 24v19M35 23.5L46 43"/>'],
  ["api-gateway", "API gateway", "Networking",
    '<path d="M18 50V25a14 14 0 0 1 28 0v25"/><path d="M12 50h40"/><path d="M28 30l7 6-7 6"/>'],
  ["cdn", "CDN", "Networking",
    '<circle cx="32" cy="32" r="17"/><ellipse cx="32" cy="32" rx="7" ry="17"/><path d="M15 32h34"/>' +
    '<circle cx="18" cy="18" r="3" fill="#fff"/><circle cx="48" cy="22" r="3" fill="#fff"/><circle cx="44" cy="48" r="3" fill="#fff"/>'],
  ["dns", "DNS", "Networking",
    '<path d="M32 12v40"/><path d="M18 18h22l6 5-6 5H18z"/><path d="M46 32H24l-6 5 6 5h22z"/>'],
  ["router", "Router / gateway", "Networking",
    '<circle cx="32" cy="32" r="18"/><path d="M24 26h16l-4-4M40 38H24l4 4"/>'],
  ["internet", "Internet", "Networking",
    '<path d="M22 46h21a10 10 0 0 0 1-20 13 13 0 0 0-25-1 10.5 10.5 0 0 0 3 21z"/>'],
  ["firewall", "Firewall", "Security",
    '<rect x="13" y="15" width="38" height="34" rx="2"/><path d="M13 26.3h38M13 37.6h38M26 15v11.3M39 15v11.3M19 26.3v11.3M32 26.3v11.3M45 26.3v11.3M26 37.6V49M39 37.6V49"/>'],
  ["identity", "Identity / auth", "Security",
    '<circle cx="23" cy="32" r="8"/><path d="M31 32h20M45 32v7M39 32v5"/>'],
  ["secrets", "Secrets vault", "Security",
    '<rect x="18" y="29" width="28" height="21" rx="3"/><path d="M24 29v-6a8 8 0 0 1 16 0v6"/><path d="M32 37v6"/>'],
  ["user", "User", "Clients",
    '<circle cx="32" cy="23" r="8"/><path d="M17 50c0-8.5 6.7-14 15-14s15 5.5 15 14"/>'],
  ["users", "Users", "Clients",
    '<circle cx="25" cy="25" r="7"/><path d="M12 48c0-7.5 5.8-12 13-12s13 4.5 13 12"/>' +
    '<circle cx="42" cy="22" r="6"/><path d="M40 33c7 0 12 4 12 11"/>'],
  ["browser", "Web browser", "Clients",
    '<rect x="11" y="15" width="42" height="34" rx="3"/><path d="M11 24h42"/>' +
    '<circle cx="17" cy="19.5" r="1.3" fill="#fff"/><circle cx="22" cy="19.5" r="1.3" fill="#fff"/><circle cx="27" cy="19.5" r="1.3" fill="#fff"/>'],
  ["mobile", "Mobile app", "Clients",
    '<rect x="21" y="11" width="22" height="42" rx="4"/><path d="M29 47h6"/>'],
  ["monitoring", "Monitoring", "Operations",
    '<path d="M13 14v36h38"/><path d="M19 40l8-11 7 6 11-15"/>'],
  ["scheduler", "Scheduler", "Operations",
    '<circle cx="32" cy="33" r="17"/><path d="M32 23v10l7 5"/>'],
  ["logs", "Logs", "Operations",
    '<rect x="16" y="12" width="32" height="40" rx="3"/><path d="M22 22h20M22 30h20M22 38h20M22 46h12"/>'],
];

function genericSvg(entry) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<rect x="2" y="2" width="60" height="60" rx="12" fill="' + COLORS[entry[2]] + '"/>' +
    '<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
    entry[3] + '</g></svg>';
}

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
function findSpot(ex, cx, cy) {
  const boxes = ex.getSceneElements().map(function (el) {
    const x2 = el.x + el.width, y2 = el.y + el.height;
    return [Math.min(el.x, x2), Math.min(el.y, y2), Math.max(el.x, x2), Math.max(el.y, y2)];
  });
  function free(x, y) {
    const l = x - 60, t = y - 40, r = x + 60, b = y + 64;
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
    const x = cx + spots[i][0] * 140, y = cy + spots[i][1] * 130;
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
  const els = convertToExcalidrawElements([
    { type: "image", fileId: fileId, x: cx - size / 2, y: cy - size / 2, width: size, height: size },
    { type: "text", x: cx, y: cy + size / 2 + 6, text: item.title, fontSize: 16, fontFamily: 6, textAlign: "center", strokeColor: "#1e1e1e" },
  ]);
  const gid = randomId();
  const out = els.map(function (el) {
    const copy = Object.assign({}, el, { groupIds: [gid] });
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
  const [tab, setTab] = useState(localStorage.getItem("wb.shapesTab") || "generic");
  const [query, setQuery] = useState("");
  const [packs, setPacks] = useState({});
  const [failed, setFailed] = useState({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(function () {
    localStorage.setItem("wb.shapesTab", tab);
    if (tab === "generic" || packs[tab]) return;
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
      setNote("Couldn’t load that icon. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const all = tab === "generic" ? GENERIC_ITEMS : packs[tab];
  const q = query.trim().toLowerCase();
  let body;
  if (!all) {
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
      [["generic", "General"], ["aws", "AWS"], ["azure", "Azure"]].map(function (t) {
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
    tab !== "generic" ? h("div", { className: "shape-credit" }, PACKS[tab].credit) : null
  );
}
