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
