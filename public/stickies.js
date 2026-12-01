// Event storming sticky notes, shared by the Shapes panel and the agent (MCP) tools
// so both use the same colours and sizes.
//
// Colours follow Alberto Brandolini's EventStorming conventions as written up in the
// DDD Crew "EventStorming Glossary & Cheat sheet": orange domain events, blue commands,
// small yellow actors, big pale yellow aggregates (Brandolini now calls them
// constraints), big lilac policies, green read models, wide pink external systems,
// neon pink hotspots turned slightly askew, and green opportunities. Teams vary, so
// the panel also offers a legend to put on the board.
// No template literals on purpose (see worker/index.js).

export const STICKY_TYPES = [
  { id: "event", name: "Domain event", fill: "#ffb057", width: 160, height: 160, angle: 0,
    meaning: "Something that happened in the domain, in the past tense.", example: "Order placed",
    aliases: ["domain event", "events"] },
  { id: "command", name: "Command", fill: "#8fcbff", width: 160, height: 160, angle: 0,
    meaning: "An action or decision someone asks the system to do.", example: "Place order",
    aliases: ["action"] },
  { id: "actor", name: "Actor", fill: "#fff27a", width: 100, height: 100, angle: 0,
    meaning: "The person or role who issues a command.", example: "Customer",
    aliases: ["user", "person", "role", "agent"] },
  { id: "aggregate", name: "Aggregate", fill: "#fff6bf", width: 260, height: 200, angle: 0,
    meaning: "The thing that accepts or rejects commands and enforces the rules.", example: "Order",
    aliases: ["constraint", "entity"] },
  { id: "policy", name: "Policy", fill: "#d9b8f5", width: 200, height: 180, angle: 0,
    meaning: "A reaction to an event: whenever this happens, then do that.", example: "When payment fails, notify customer",
    aliases: ["reaction", "process", "rule"] },
  { id: "read_model", name: "Read model", fill: "#b6ecb0", width: 160, height: 160, angle: 0,
    meaning: "Information someone needs to see to make a decision.", example: "Cart summary",
    aliases: ["read model", "readmodel", "view", "query model", "information"] },
  { id: "external_system", name: "External system", fill: "#ffc4dc", width: 260, height: 140, angle: 0,
    meaning: "A third-party dependency or another system outside our control.", example: "Payment provider",
    aliases: ["external system", "external", "system", "third party", "3rd party", "dependency"] },
  { id: "hotspot", name: "Hotspot", fill: "#ff5ca8", width: 160, height: 160, angle: -0.26,
    meaning: "A question, risk, conflict or something we don't know yet.", example: "What if stock runs out?",
    aliases: ["hot spot", "question", "problem", "risk"] },
  { id: "opportunity", name: "Opportunity", fill: "#6edc7c", width: 160, height: 160, angle: 0.26,
    meaning: "An idea or chance to improve things.", example: "Offer saved carts",
    aliases: ["idea", "improvement"] },
];

// Find a type by id, name or alias ("Read model", "read-model", "3rd party", ...).
export function stickyType(value) {
  const v = String(value || "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!v) return null;
  for (let i = 0; i < STICKY_TYPES.length; i++) {
    const t = STICKY_TYPES[i];
    if (t.id.replace(/_/g, " ") === v || t.name.toLowerCase() === v || t.aliases.indexOf(v) !== -1) return t;
  }
  return null;
}

// The type a board element was placed as, if any.
export function stickyTypeOf(el) {
  const id = el && el.customData && el.customData.sticky;
  if (!id) return null;
  for (let i = 0; i < STICKY_TYPES.length; i++) if (STICKY_TYPES[i].id === id) return STICKY_TYPES[i];
  return null;
}
