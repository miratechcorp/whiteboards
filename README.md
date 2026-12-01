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
