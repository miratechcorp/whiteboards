// Platform-agnostic architecture icons, shared by the Shapes panel (browser)
// and the MCP tools (server). Plain data, no imports, no template literals.
// Each is a coloured rounded tile with a white line drawing, so it reads in
// both light and dark mode.
export const COLORS = {
  Compute: "#4263eb",
  Data: "#2f9e44",
  Messaging: "#e8590c",
  Networking: "#7048e8",
  Security: "#e03131",
  Clients: "#495057",
  Operations: "#0c8599",
};

export const GENERIC = [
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

export function genericSvg(entry) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<rect x="2" y="2" width="60" height="60" rx="12" fill="' + COLORS[entry[2]] + '"/>' +
    '<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
    entry[3] + '</g></svg>';
}
