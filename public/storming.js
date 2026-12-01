// Reading an event storming board as a list: every sticky placed as an event storming
// type, grouped by bounded context (the frame it sits in) and by type, in timeline
// order (left to right, then top to bottom). Shared by the app's Export panel and the
// agent tool export_board, so both give the same result.
// No template literals on purpose (see worker/index.js).

import { STICKY_TYPES, stickyTypeOf } from "./stickies.js";

// Sticky types people can dot-vote on.
export const VOTE_TYPES = ["event", "hotspot"];

function textOf(byContainer, el) {
  const t = byContainer.get(el.id);
  const s = t ? String(t.originalText || t.text || "") : "";
  return s.replace(/\s+/g, " ").trim();
}

function centre(el) {
  return { x: el.x + el.width / 2, y: el.y + el.height / 2 };
}

function inside(p, f) {
  return p.x >= f.x && p.x <= f.x + f.width && p.y >= f.y && p.y <= f.y + f.height;
}

// elements: the board's elements (deleted ones are skipped). votes: { elementId: { email: count } }.
export function stormingModel(elements, votes) {
  const live = (elements || []).filter(function (el) { return el && !el.isDeleted; });
  const byContainer = new Map();
  live.forEach(function (el) { if (el.type === "text" && el.containerId) byContainer.set(el.containerId, el); });
  const frames = live.filter(function (el) { return el.type === "frame" || el.type === "magicframe"; })
    .sort(function (a, b) { return a.x - b.x || a.y - b.y; });
  const frameById = new Map();
  frames.forEach(function (f, i) { frameById.set(f.id, { id: f.id, name: String(f.name || "").trim() || ("Frame " + (i + 1)), el: f }); });

  const items = [];
  live.forEach(function (el) {
    const t = stickyTypeOf(el);
    if (!t || el.type === "text") return;
    let ctx = el.frameId && frameById.get(el.frameId);
    if (!ctx) {
      const p = centre(el);
      const f = frames.find(function (fr) { return inside(p, fr); });
      if (f) ctx = frameById.get(f.id);
    }
    const v = votes && votes[el.id];
    let count = 0;
    if (v) Object.keys(v).forEach(function (k) { count += Number(v[k]) || 0; });
    items.push({ id: el.id, type: t.id, typeName: t.name, text: textOf(byContainer, el), context: ctx ? ctx.name : null, votes: count, x: el.x, y: el.y });
  });
  items.sort(function (a, b) { return a.x - b.x || a.y - b.y; });

  const contexts = [];
  function group(name) {
    let g = contexts.find(function (c) { return c.name === name; });
    if (!g) {
      g = { name: name, types: {} };
      contexts.push(g);
    }
    return g;
  }
  frames.forEach(function (f) { group(frameById.get(f.id).name); });
  items.forEach(function (it) {
    const g = group(it.context);
    (g.types[it.type] = g.types[it.type] || []).push(it);
  });
  // Contexts with nothing in them say nothing useful in an export.
  const used = contexts.filter(function (c) { return Object.keys(c.types).length; });
  const counts = {};
  STICKY_TYPES.forEach(function (t) { counts[t.id] = 0; });
  items.forEach(function (it) { counts[it.type]++; });
  return { contexts: used, items: items, counts: counts };
}

function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many);
}

const PLURAL_NAMES = {
  event: "Domain events", command: "Commands", actor: "Actors", aggregate: "Aggregates", policy: "Policies",
  read_model: "Read models", external_system: "External systems", hotspot: "Hotspots", opportunity: "Opportunities",
};

export function toMarkdown(model, boardName, when) {
  const lines = [];
  lines.push("# " + (boardName || "Board") + ": event storming export");
  lines.push("");
  lines.push("Exported " + (when || new Date()).toISOString().slice(0, 16).replace("T", " ") + " UTC. Items are in timeline order, left to right.");
  if (!model.items.length) {
    lines.push("");
    lines.push("No event storming stickies on this board yet.");
    return lines.join("\n") + "\n";
  }
  model.contexts.forEach(function (c) {
    lines.push("");
    lines.push("## " + (c.name ? "Bounded context: " + c.name : "Outside any bounded context"));
    STICKY_TYPES.forEach(function (t) {
      const list = c.types[t.id];
      if (!list || !list.length) return;
      lines.push("");
      lines.push("### " + PLURAL_NAMES[t.id]);
      lines.push("");
      list.forEach(function (it, i) {
        lines.push((i + 1) + ". " + (it.text || "(no text)") + (it.votes ? " (" + plural(it.votes, "vote", "votes") + ")" : ""));
      });
    });
  });
  return lines.join("\n") + "\n";
}

export function toJson(model, boardName, boardId, when) {
  return {
    board: { id: boardId || null, name: boardName || null },
    exported_at: (when || new Date()).toISOString(),
    counts: model.counts,
    contexts: model.contexts.map(function (c) {
      const out = { name: c.name };
      STICKY_TYPES.forEach(function (t) {
        const list = c.types[t.id];
        if (list && list.length) {
          out[t.id] = list.map(function (it) {
            const o = { id: it.id, text: it.text };
            if (it.votes) o.votes = it.votes;
            return o;
          });
        }
      });
      return out;
    }),
  };
}
