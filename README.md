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

## Public deployment

| Setting | Value |
| --- | --- |
| Node.js runtime | `24.20.0` |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` (production default) |
| `PORT` | Use the host-provided value, or set `3000` if the platform asks for a fixed port. |
| `SCAN_ORIGIN` | The actual public HTTPS origin, for example `https://menu.example.com`. Use only the scheme, hostname, and port if needed. |
| `SCAN_DB` | Absolute file path on a writable persistent volume, for example `/var/data/scantodine.sqlite` with the volume mounted at `/var/data`. |
| `SCAN_OWNER_PASSWORD_SPICE_CORNER` | A generated secret of at least 20 characters for `spice-corner`. |
| `SCAN_OWNER_PASSWORD_BENGAL_KITCHEN` | A different generated secret of at least 20 characters for `bengal-kitchen`. |

The build step installs the locked runtime dependencies. Production requires the
HTTPS origin, explicit database path, and both secrets before it will listen.
The host should terminate HTTPS and forward requests to the app's HTTP port.
Allow form bodies up to at least 4.3 MB at the proxy for photo uploads.

Run one app instance with the same mounted volume and database path across
restarts and releases. Stop the old app before starting the replacement. The
volume directory must already exist and be writable by the app, including for
SQLite's WAL and shared-memory files. Guest orders, menu changes, and uploaded
photo bytes are stored together in SQLite. Back up the database to storage
outside the volume. Owner sessions are in memory, so owners sign in again
after a restart or deployment.

To carry existing data into production, pause writes on the source app and place
a consistent SQLite backup at the destination `SCAN_DB` path before first boot.
Use SQLite's backup API or CLI `.backup` so committed WAL changes are included.
Production replaces the stored owner password hashes with hashes of the configured
secrets on startup while preserving orders, photos, and menu data. To rotate a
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
Production checks start separate processes and use temporary SQLite files to
verify restart and release replacement behavior.

## Menu photography

The menu footer links to each restaurant's photo credits, including the
creators, original sources, and licenses for the demo photography. Internet
access is required for the demo photos. Uploaded photos are stored locally and
work offline.

In the owner dashboard, search Google Images by dish name, then paste a
permitted image URL and its original source page, or upload a JPEG, PNG, or
WebP up to 1 MB. Enter any required credit under **Photo attribution**, review
the preview, confirm permission, and save. Use **Remove current photo** to
restore the placeholder.

To run with installed Chrome in PowerShell, set
`$env:SCAN_BROWSER_CHANNEL='chrome'` before running `npm test`.
