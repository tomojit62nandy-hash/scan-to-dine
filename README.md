# ScanToDine

ScanToDine is a restaurant QR menu, guest ordering system, and private owner dashboard.
AI assistance was used during development and testing.

## Run locally

Use Node.js 24 or later. From the project folder:

```sh
npm install
npm start
```

Open http://127.0.0.1:3000/menu/spice-corner for the Spice Corner menu.
Open http://127.0.0.1:3000/owner/login for the owner dashboard. Demo usernames
are `spice-corner` and `bengal-kitchen`. Both use `scan-demo-2026`.

Orders and menu changes persist in a local SQLite database. Guest history uses
a persistent browser cookie. Use the same browser and address to revisit it.
Tokens restart daily per restaurant in Asia/Kolkata. Sales count payments
recorded today. The owner QR button generates a PNG for the restaurant URL.
For phone scanning, run with HOST=0.0.0.0 and set SCAN_ORIGIN to the LAN URL
reachable by the phone. Use a stable HTTPS origin before printing production
QR codes. The seeded credentials and in-memory sessions are for local demos.

## Browser test

```sh
npx playwright install chromium
npm test
```

The test starts its own server with an in-memory database on port 3107.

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
