# ScanToDine

ScanToDine is a restaurant QR menu, guest ordering system, and private owner dashboard.
AI assistance was used during development and testing.

## Run locally

Use Node.js 24.20.0. From the project folder:

```sh
npm ci
npm start
```

Open http://127.0.0.1:3000/menu/spice-corner for the Spice Corner menu.
For local owner sign-in, set `SCAN_DEMO_PASSWORD` to a password of your choice
before starting the app. Open http://127.0.0.1:3000/owner/login and sign in as
`spice-corner` or `bengal-kitchen` with that password. Production uses the
separate secrets listed below.

Orders and menu changes persist in a local SQLite database. Guest history uses
a persistent browser cookie. Use the same browser and address to revisit it.
Tokens restart daily per restaurant in Asia/Kolkata. Sales count payments
recorded today. The owner QR button generates a PNG for the restaurant URL.
For phone scanning, set `HOST=0.0.0.0` and set `SCAN_ORIGIN` to the LAN origin
reachable by the phone.

## Render Free deployment

| Setting | Value |
| --- | --- |
| Node.js runtime | `24.20.0` |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` (production default) |
| `PORT` | Use the host-provided value, or set `3000` if the platform asks for a fixed port. |
| `SCAN_ORIGIN` | The actual public HTTPS origin, for example `https://menu.example.com`. Use only the scheme, hostname, and port if needed. |
| `TURSO_DATABASE_URL` | Your database's `libsql://` URL from Turso. An HTTPS database origin also works. |
| `TURSO_AUTH_TOKEN` | A database token with read and write access. Store it as a secret in Render. |
| `SCAN_OWNER_PASSWORD_SPICE_CORNER` | A generated secret of at least 20 characters for `spice-corner`. |
| `SCAN_OWNER_PASSWORD_BENGAL_KITCHEN` | A different generated secret of at least 20 characters for `bengal-kitchen`. |

The build step installs the locked runtime dependencies. Production validates
the HTTPS origin and both owner secrets, then initializes the schema through
Turso's HTTPS SQL endpoint before listening. Render terminates HTTPS and forwards
requests to the app's HTTP port. Photo forms can require up to 4.3 MB.

Keep the same Turso database URL across restarts and releases. Menus, guest
orders, payment status, and uploaded photo bytes are stored in Turso. Order
tokens increase automatically for each restaurant and each Asia/Kolkata date.
Owner sessions are in memory, so owners sign in again after a restart or deployment.

`SCAN_DB` applies to local development only. The app upgrades an existing local
SQLite file on first local start. A new Turso database starts with the sample menus.
Any transfer of existing local orders and photos into Turso is a separate import.
Production authenticates owners using the two Render secrets. To rotate an owner
password, update its secret and restart the app.

After the public HTTPS domain is active, sign in as each owner and generate a
fresh PNG from **Restaurant QR code**. Scan it on a phone to verify that it opens
`https://<your-domain>/menu/<restaurant-slug>` before printing it. `SCAN_ORIGIN`
also controls the app's secure cookies and which browser origins can submit forms.

## Browser test

```sh
npx playwright install chromium
npm test
```

The browser tests start a server with an in-memory database on port 3107.
Set `SCAN_TEST_PORT` to use another port if 3107 is already in use.
Production checks exercise the Turso HTTP request and response format against a
local SQLite-backed test endpoint. They verify order and photo persistence across
app replacement without sending test records to a live database.

## Menu photography

The menu footer links to each restaurant's photo credits, including the
creators, original sources, and licenses for the demo photography. Internet
access is required for the demo photos. Uploaded photos are served by ScanToDine
from local SQLite in development or Turso in production.

In the owner dashboard, search Google Images by dish name, then paste a
permitted image URL and its original source page, or upload a JPEG, PNG, or
WebP up to 1 MB. Enter any required credit under **Photo attribution**, review
the preview, confirm permission, and save. Use **Remove current photo** to
restore the placeholder.

To run with installed Chrome in PowerShell, set
`$env:SCAN_BROWSER_CHANNEL='chrome'` before running `npm test`.
