# Whiteboard

Personal whiteboard at https://whiteboard.orangecastle.net — an infinite canvas with sticky notes,
shapes, arrows, pen, text, images, undo/redo, and boards saved server-side.

## How it's built

- **Hosting:** one Cloudflare Worker (`whiteboard`) on the custom domain, free plan. workers.dev is off.
- **Database:** Cloudflare D1 (`whiteboard`), schema in `schema.sql`. Boards are scoped by the signed-in email.
- **Sign-in:** Cloudflare Access app "Whiteboard" (email one-time code, 30-day session, one allowed email).
  The Worker also verifies the Access JWT (`Cf-Access-Jwt-Assertion`) on every `/api` call.
- **Front end:** `public/` — plain ES modules, React 19 + Excalidraw 0.18.1 (MIT) loaded from esm.sh via an
  import map; no build step. The Worker serves these files as text modules.

## Architecture shapes

The **Shapes** button (top right) opens a panel with three tabs. Click a tile to drop it in an empty spot near the middle of the view, or drag it to where you want it. Each shape is an icon grouped with a text label you can double-click to edit.

- **General**: 33 platform-agnostic shapes drawn in `public/shapes.js` (compute, data, messaging, networking, security, clients, operations).
- **AWS**: all 316 icons from AWS Architecture Icons (release 04302026), CC BY-ND 2.0.
- **Azure**: all 636 icons from Azure Architecture Icons (V24), used as Microsoft permits for architecture diagrams.

Both official sets come unmodified from the `@squinch/pack-aws@0.24.0` and `@squinch/pack-azure@0.24.0` npm packages and are loaded through jsDelivr when the tab opens. A placed icon is copied into the board's files, so saved boards don't depend on the CDN. Icons are never recoloured or edited, as both licences require.

## Event storming stickies

The Shapes panel's **Stickies** tab has one-click sticky notes for event storming, each with its name and what it's for, in the usual colours (DDD Crew glossary):

| Sticky | Colour |
|---|---|
| Domain event | orange |
| Command | blue |
| Actor | small yellow |
| Aggregate | large pale yellow |
| Policy | lilac |
| Read model | green |
| External system (third-party dependency) | wide pink |
| Hotspot | neon pink, tilted |
| Opportunity | bright green, tilted the other way |

Opportunity and read model are both green in the conventions, so opportunity is brighter and tilted to tell them apart. **Put a legend on the board** drops a key explaining every type for newcomers. The types live in `public/stickies.js`, shared with the agent tools so both use the same colours.

## Running an event storming session

**Templates.** New board offers Blank, Big Picture, Process Modeling and Software Design. Each lays out a title, a short how-to, the sticky grammar as a key, timeline lanes and labelled frames for bounded contexts. Templates live in `worker/templates.js`.

**Session panel** (the Session button, or the main menu):
- **Follow the facilitator:** "Bring everyone here" makes everyone's view follow yours as you pan and zoom. Anyone who pans or zooms stops following, and a bar lets them rejoin. Viewers can follow too. Only editors can lead.
- **Timer:** one shared countdown for the whole board, with a phase label (2, 5, 10, 15 minutes or custom, up to 4 hours). Everyone sees it in the top bar. Editors start, pause, extend and stop it.
- **Dot voting:** an editor opens voting with a number of dots each (default 5). Everyone, viewers included, puts dots on event and hotspot stickies with the + and − badges. The top five show in the panel. Votes stay on the board after voting ends until cleared.
- **History:** the board saves a snapshot every 10 minutes while people edit, and before most of it is removed at once. Editors can save one by hand. Only the owner can restore, and a restore first saves the current board so it can be undone. Each board keeps the newest 3 to 20 snapshots within about 3 MB.
- **Export:** the whole board as PNG or PDF, and the event storming stickies as Markdown or JSON, grouped by bounded context (frame) in timeline order with their dot votes.

## Open sign-up and free-plan limits

Anyone can sign in with an email code. The Access policy "Anyone with an email address"
allows everyone, and the Worker accepts any verified email when `OPEN_SIGNUP = "true"`.
Each person only sees their own boards and boards shared with them (see Sharing below).
Set `OPEN_SIGNUP` to anything else, and the policy back to named emails, to close it again.

The addresses in `ALLOWED_EMAILS` are the owners: they are exempt from the per-person limits.

Guards in `worker/index.js`:
- 8 MB of boards and images per person (`USER_QUOTA_BYTES`). Over it, saves and image uploads get 413 `quota`; the app says so and keeps unsaved changes on the device.
- 50 boards per person (`MAX_BOARDS_PER_USER`), 403 `board_limit`.
- Images up to about 1.4 MB each (`MAX_FILE_BYTES`, as a data URL).
- When the database passes 450 MB (`DB_SOFT_LIMIT_BYTES`), anything that adds data gets 507 `storage_full` for everyone.

Cloudflare free-plan limits this runs into:
- Zero Trust: 50 users (seats). A seat is taken when someone signs in. Seats expire after a month of inactivity (Zero Trust organization setting), so returning users take a seat again.
- D1: 500 MB per database, 5 million rows read and 100,000 rows written per day (resets 00:00 UTC). Over a daily limit, queries fail until the reset; data is kept.
- Workers: 100,000 requests per day and 10 ms CPU per request.

## Sharing and live editing

The board owner opens **Share**, enters one or more emails and picks **Can edit** or **Can view**.
There's no email sending (Cloudflare only sends mail to arbitrary addresses on Workers Paid), so:
- the invite shows on the person's boards page the next time they sign in with that email, and also when
  they open the board link; they **Accept** or **Decline**;
- the dialog gives a **Copy board link** button and an **Email them the link** mailto that opens the owner's mail app.

Until an invite is accepted the board stays closed to that person. The owner can change someone's access or
remove them at any time; it takes effect on open sessions straight away. Members can leave a board from their
boards page. Only the owner can rename, delete or share a board. Up to 100 people per board.

Live editing runs through a Durable Object (`BoardRoom`, one per board, SQLite class with WebSocket hibernation):
- everyone on the board gets each change within about a tenth of a second, plus live cursors and names;
- changes merge per shape (higher version wins), so two people editing different shapes never overwrite each other;
- viewers' sessions open in view mode and the room rejects any edit they send;
- the room saves to D1 two seconds after the last change and when the last person leaves;
- an editor who loses the connection keeps working; changes are kept on the device and sent on reconnect.

Free-plan limits for live sessions (Durable Objects on Workers Free):
- 100,000 Durable Object requests a day; WebSocket messages count 20 to 1, so about 2 million live updates a day.
- 13,000 GB-s of duration a day. Hibernation means an idle room costs nothing; an active session costs only while messages flow.
- 5 GB total Durable Object storage (the room keeps its scene in memory and in D1, not in its own storage).

A team of about ten drawing for an hour sends well under the daily allowance.

## AI agents (MCP)

The Worker is also a remote MCP server at `https://whiteboard.orangecastle.net/mcp`, so an agent such as Claude can read and draw on boards.

How an agent signs in (OAuth): when you connect, the agent opens the whiteboard's own sign-in (Cloudflare Access email code), then a consent page asking whether to let it use your boards. The agent then acts as you, with exactly your access: boards you own or edit it can draw on, boards you only view it can read. Its changes go through the live room, so everyone on the board sees them at once. Nothing to copy or paste, and you can disconnect any agent from the "AI agents" section on the Boards page. Tokens last an hour and refresh for 30 days.

Connect it:
- Claude (web, desktop, mobile): Settings, Connectors, Add custom connector, paste `https://whiteboard.orangecastle.net/mcp`, then Connect and sign in.
- Claude Code: `claude mcp add --transport http whiteboard https://whiteboard.orangecastle.net/mcp`, then run `/mcp` and sign in.

Tools:
- `list_boards`: boards you can open, with your role on each.
- `create_board`: a new board you own, blank or from a template (`big_picture`, `process_modeling`, `software_design`).
- `get_board`: a board's elements (ids, kind, text, position, size, colour, arrow ends).
- `add_elements`: stickies, shapes (rectangle, ellipse, diamond), architecture icons, text, lines and arrows that connect elements. Stickies take an event storming role (event, command, actor, aggregate, policy, read_model, external_system, hotspot, opportunity) for the standard colours, and elements without a position are laid out left to right.
- `update_elements`: move, resize, recolour or re-text elements.
- `delete_elements`: remove elements (arrows that joined them are left loose).
- `find_icons`: search the architecture icons (generic, AWS, Azure) by name.
- `export_board`: the board's event storming stickies as Markdown or JSON, grouped by bounded context in timeline order, with dot votes.

Required Access setting: the MCP and OAuth endpoints must be reachable without the Access sign-in, because an agent can't type an email code. In Zero Trust, Access, Applications, add a self-hosted application named "Whiteboard agents" for `whiteboard.orangecastle.net` with the paths `/mcp`, `/oauth` and `/.well-known`, and a policy with the action Bypass and the selector Everyone. The more specific paths win over the main app, so the rest of the site stays behind sign-in. `/authorize` stays behind Access, which is how the agent's user is identified, and `/mcp` accepts only the tokens issued there.

Free-plan note: OAuth grants and tokens live in the `whiteboard-oauth` KV namespace (1,000 writes a day on Workers Free; each sign-in or refresh is a few writes).

## API

`GET /api/me` · `GET /api/invites` · `POST /api/invites/:id/accept|decline` · `GET|POST /api/boards` ·
`GET|PATCH|DELETE /api/boards/:id` · `GET /api/boards/:id/ws` (WebSocket) · `PUT /api/boards/:id/thumbnail` ·
`GET|POST /api/boards/:id/members` · `PATCH|DELETE /api/boards/:id/members/:email` · `GET|PUT /api/boards/:id/files/:fileId`.
`GET /api/templates` · `GET|POST /api/boards/:id/snapshots` · `POST /api/boards/:id/snapshots/:snapId/restore` (owner only).
`GET /api/agents` · `DELETE /api/agents/:id` (connected agents). Board contents are saved through the WebSocket or the MCP tools.

## Develop

```
npm install
npx wrangler d1 execute whiteboard --local --file=schema.sql
npm run dev        # local, sign-in check off
npm run deploy     # needs a Cloudflare API token in CLOUDFLARE_API_TOKEN
```

Note: the files avoid JavaScript template literals (backticks) so they can be embedded as raw strings when
deploying through the Cloudflare API.

## Next ideas

- Self-host Excalidraw (Vite build + Workers static assets) instead of esm.sh
- Board folders/search
- Images in R2 instead of D1 rows (current limit about 1.4 MB per image)
