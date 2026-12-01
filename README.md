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

## API

`GET /api/me` · `GET /api/invites` · `POST /api/invites/:id/accept|decline` · `GET|POST /api/boards` ·
`GET|PATCH|DELETE /api/boards/:id` · `GET /api/boards/:id/ws` (WebSocket) · `PUT /api/boards/:id/thumbnail` ·
`GET|POST /api/boards/:id/members` · `PATCH|DELETE /api/boards/:id/members/:email` · `GET|PUT /api/boards/:id/files/:fileId`.
Board contents are saved through the WebSocket only.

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
- Event-storming templates (colour-coded notes for events, commands, aggregates, policies); board folders/search
- Images in R2 instead of D1 rows (current limit about 1.4 MB per image)
