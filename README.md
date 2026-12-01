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
Each person only sees and edits their own boards (every query is filtered by their email).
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

## API

`GET /api/me` · `GET|POST /api/boards` · `GET|PUT|PATCH|DELETE /api/boards/:id` · `PUT /api/boards/:id/files/:fileId`.
`PUT` takes `baseVersion` and returns 409 if the board changed elsewhere (no silent overwrites).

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

- Real-time collaboration (Durable Object + WebSocket, reconcileElements)
- Self-host Excalidraw (Vite build + Workers static assets) instead of esm.sh
- Share a read-only link to a board; board folders/search; templates
- Images in R2 instead of D1 rows (current limit about 1.4 MB per image)
