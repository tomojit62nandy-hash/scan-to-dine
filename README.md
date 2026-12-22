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
recorded today. **Restaurant QR code** opens the general menu QR. Under
**Table links and QR codes**, enter a table number to open a printable QR and
its link, such as `/menu/spice-corner?table=7`. The table carries through to checkout.
Guests can browse the menu and build a cart without a code. The owner can
activate a dine-in code on the **Owner counter**. Cashiers do this in **Table
reception**. Share the code with seated guests. It expires after 15 minutes. Activating another
code for that table replaces the previous one. Guests enter it at checkout.
Counter pickup needs no code.
For phone scanning during development, connect the phone to the same Wi-Fi,
set `HOST=0.0.0.0` and `SCAN_ORIGIN=http://<computer-LAN-IP>:3000`, then use
the LAN address in the phone and desktop browsers.

The **Owner counter** at `/owner` shows live orders, staff requests, and daily
sales. Each order shows the table, token, items, quantities, service status, and
payment status. Select **Settle bill** on an order to review and confirm payment
on the counter dashboard at any service stage. **Preparing**, **Ready**, and
**Served** updates are optional. **Guest preview** opens the public menu in a
separate tab. Menu management and settings use the same Owner session.

Optional Kitchen access is set in **Kitchen settings**. Kitchen staff can view
and update their restaurant's orders at `/kitchen/login`. Optional Cashier access
is set in **Payment settings** along with the merchant UPI QR. Cashiers use
`/cashier/login` to activate codes, review bills, and record payments for their
restaurant. Only the owner can see daily sales, edit the menu or settings, and
set or disable staff passwords. Disabling a role signs out its current sessions.
Guests can reopen the itemized bill using the order token link in **My orders**.
On an unpaid dine-in order they can choose **Pay at table** or **Pay at counter**.
The order and the staff bill show the selected location. The restaurant's
configured UPI QR is available for payment at the table. An owner or cashier
still confirms receipt before the bill shows Paid.

### 10-table local demo

Start a local instance with `SCAN_DEMO_PASSWORD` and sign in as `spice-corner`
or `bengal-kitchen`. **10-table demo** on the Owner counter opens the public
menu and printable QR for tables 1–10 of the signed-in restaurant. For a
walkthrough, use table 10. Activate its code from the Owner counter, open its
menu, place a guest order, choose where to pay, and record a simulated payment
back at the counter. Use a separate `SCAN_DB` file or `:memory:` so the demo
starts with sample menus and no orders. The demo section is unavailable in
production.

## Render Free deployment

| Setting | Value |
| --- | --- |
| Node.js runtime | `24.20.0` via `.node-version`. If `NODE_VERSION` is set in Render, it must also be `24.20.0`. |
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
orders, receipts, staff requests, uploaded photo bytes, feedback, and restaurant
settings are stored in Turso. Owner, kitchen, and cashier sessions are in memory,
so staff sign in again after a restart or deployment.

`SCAN_DB` applies to local development only. The app upgrades an existing local
SQLite file on first local start. A new Turso database starts with the sample menus.
Any transfer of existing local orders and photos into Turso is a separate import.
Production authenticates owners using the two Render secrets. To rotate an owner
password, update its secret and restart the app.

### Release order

1. Back up the existing Turso database. If data lives only in local SQLite,
   arrange a separate, validated import before replacing a public data source.
2. Rotate any Turso token that was shared outside the Render secret store. Save
   the replacement as `TURSO_AUTH_TOKEN` and generate distinct owner passwords.
   Leave `SCAN_DEMO_PASSWORD` and local database files out of the release.
3. Configure Render with the table above. Keep Auto-Deploy off while pushing an
   approved release commit if the deploy needs a separate approval. Deploy that
   commit when approved. Startup applies additive schema changes automatically.
4. After the public HTTPS domain is active, sign in as each owner, open their
   menu, kitchen, and Table reception, and check existing photos, orders, and
   receipts. Generate fresh restaurant and table QR codes and scan them from a
   phone before printing. `SCAN_ORIGIN` also controls secure cookies and accepted
   browser form origins.

### Payments and Google reviews

Both owner and cashier can record Cash, Card, UPI, and UPI via QR after
verifying receipt. If the connection drops while saving, reopen the bill.
An existing receipt shows the original confirmation. If it shows Unpaid,
verify the original transaction before recording it. Staff can keep recording
cash, card, and UPI payments when no merchant QR has been uploaded.

Automatic online checkout needs an approved payment provider. For example,
enable Razorpay Test Mode for the restaurant merchant account and provide the
test Key ID, test Key Secret, and webhook signing secret through a secure
channel. Integration needs server-created provider orders for the stored amount,
a verified captured-payment event, and an idempotent write to the original bill.
Use test transactions before enabling any live credentials.

In each restaurant’s Google Business Profile, choose **Read reviews → Get more
reviews** and copy the review link into **Google reviews** in the owner
dashboard. ScanToDine accepts the direct `g.page/r/…/review` link and the
`search.google.com/local/writereview?placeid=…` form. The link is shown on that
restaurant’s guest order page and in **My orders**.

### WhatsApp delivery

Owners can opt in using their WhatsApp number in international format and
choose a summary time in India Standard Time. The order and outbox entry are
committed together. The app retries failed submissions using the same delivery
key. Each summary uses confirmed payments from local midnight up to the chosen
time. A summary missed during downtime can still be sent through the following
calendar day.

| Optional Render secret | Purpose |
| --- | --- |
| `SCAN_WHATSAPP_PROVIDER_URL` | HTTPS endpoint of an idempotent WhatsApp delivery relay. |
| `SCAN_WHATSAPP_PROVIDER_TOKEN` | Bearer token for that relay. |
| `SCAN_WHATSAPP_SCHEDULER_TOKEN` | Separate random secret of at least 32 characters for the scheduler endpoint. |

1. Set up a WhatsApp Business Platform sender and an authorized test
   recipient. Have Meta or a WhatsApp Business provider approve the order and
   sales-summary templates. Configure your relay with the sender ID, provider
   access token, and the approved template mappings.
2. The relay accepts `POST` JSON with `to`, `template`, and `parameters`, plus
   `Authorization: Bearer <provider-token>` and an `Idempotency-Key` header.
   Map `new_order` to `{restaurant, orderToken, table}` and `daily_sales` to
   `{restaurant, date, totalPaise}`. Return a 2xx after durable acceptance.
   Persist the idempotency key and return the same acceptance on a retry,
   including when the previous response was lost. A direct Meta API URL does
   not implement this relay contract.
3. Add the three secrets in Render. Free web services sleep when idle. For
   timely summaries while the service is quiet, schedule an authenticated
   `POST https://<public-host>/internal/notifications/run` at the owners’
   chosen times, with `Authorization: Bearer <scheduler-token>`. Allow for
   cold start and retry the call if it fails.
4. With an authorized test number, opt in and check an order alert and one
   scheduled summary before enabling real owner numbers.

## Browser test

```sh
npx playwright install chromium
npm test
```

The browser tests start a server with an in-memory database on port 3107.
Set `SCAN_TEST_PORT` to use another port if 3107 is already in use.
Production checks exercise the Turso HTTP request and response format against a
local SQLite-backed test endpoint. They verify additive migration and existing
data across app replacement. WhatsApp checks use a local relay that simulates an
error and a lost response. No live database or WhatsApp account is used.

## Menu photography

The menu footer links to each restaurant's photo credits, including the
creators, original sources, and licenses for the demo photography. Internet
access is required for the demo photos. Uploaded photos are served by ScanToDine
from local SQLite in development or Turso in production.

In the owner dashboard, choose **Upload photo** or **Replace photo** to preview
your own JPEG, PNG, or WebP image up to 1 MB. Use **Save dish** to save it, or
select **Remove photo** and save to clear the image. Photos are optional.

Open **Use a web image** for Google Images search and the image URL, original
source, and license fields. Confirm permission before saving a web image.

To run with installed Chrome in PowerShell, set
`$env:SCAN_BROWSER_CHANNEL='chrome'` before running `npm test`.
