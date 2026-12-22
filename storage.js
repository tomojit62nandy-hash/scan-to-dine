import { DatabaseSync } from 'node:sqlite';
import { notificationSchema, notificationStorage } from './notifications.js';

const defaultPrepMinutes = 20;

const schema = [
  'CREATE TABLE IF NOT EXISTS scan_restaurants (slug TEXT PRIMARY KEY, name TEXT NOT NULL, salt TEXT, hash TEXT)',
  `CREATE TABLE IF NOT EXISTS scan_restaurant_details (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug), description TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_restaurant_locations (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug),
    address TEXT NOT NULL, landmark TEXT NOT NULL, maps_url TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_restaurant_reviews (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug), review_url TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scan_restaurant_gst (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug), gstin TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    rate_basis_points INTEGER NOT NULL CHECK (rate_basis_points BETWEEN 0 AND 10000),
    inclusive INTEGER NOT NULL CHECK (inclusive IN (0, 1)),
    CHECK (enabled = 0 OR (length(gstin) = 15 AND rate_basis_points > 0))
  )`,
  `CREATE TABLE IF NOT EXISTS scan_kitchen_settings (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug),
    prep_minutes INTEGER NOT NULL CHECK (prep_minutes BETWEEN 1 AND 240), salt TEXT, hash TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS scan_payment_settings (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug), upi_qr TEXT NOT NULL DEFAULT '',
    cashier_salt TEXT, cashier_hash TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS scan_menu (
    slug TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, image TEXT,
    PRIMARY KEY (slug, id)
  )`,
  `CREATE TABLE IF NOT EXISTS scan_orders (
    slug TEXT NOT NULL, id TEXT NOT NULL, guest TEXT NOT NULL, date TEXT NOT NULL,
    token INTEGER NOT NULL, status TEXT NOT NULL, paid_at TEXT, body TEXT NOT NULL,
    PRIMARY KEY (slug, id), UNIQUE (slug, date, token)
  )`,
  `CREATE TABLE IF NOT EXISTS scan_table_codes (
    slug TEXT NOT NULL REFERENCES scan_restaurants(slug), table_key TEXT NOT NULL,
    code_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (slug, table_key)
  )`,
  `CREATE TABLE IF NOT EXISTS scan_staff_calls (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL, table_key TEXT NOT NULL, order_id TEXT NOT NULL,
    request_types TEXT NOT NULL DEFAULT '["staff"]',
    UNIQUE (slug, table_key), FOREIGN KEY (slug, order_id) REFERENCES scan_orders(slug, id)
  )`,
  `CREATE TABLE IF NOT EXISTS scan_feedback (
    slug TEXT NOT NULL, order_id TEXT NOT NULL,
    food_quality INTEGER NOT NULL CHECK (food_quality IN (1, 2, 3, 4, 5)),
    experience INTEGER NOT NULL CHECK (experience IN (1, 2, 3, 4, 5)), comment TEXT NOT NULL,
    PRIMARY KEY (slug, order_id), FOREIGN KEY (slug, order_id) REFERENCES scan_orders(slug, id)
  )`,
  'CREATE INDEX IF NOT EXISTS scan_guest_orders ON scan_orders (slug, guest)',
  'CREATE INDEX IF NOT EXISTS scan_orders_by_payment ON scan_orders (slug, paid_at)',
  'CREATE TABLE IF NOT EXISTS scan_migrations (name TEXT PRIMARY KEY)',
  ...notificationSchema,
];

const insertRestaurant = 'INSERT OR IGNORE INTO scan_restaurants (slug, name, salt, hash) VALUES (?, ?, ?, ?)';
const insertMenu = 'INSERT OR IGNORE INTO scan_menu (slug, id, body, image) VALUES (?, ?, ?, ?)';
const insertOrder = `INSERT INTO scan_orders (slug, id, guest, date, token, status, paid_at, body)`;
const activeTableCode = `SELECT 1 FROM scan_table_codes
  WHERE slug=? AND table_key=upper(?) AND code_digest=? AND expires_at>unixepoch()`;
const feedbackExists = `EXISTS (
  SELECT 1 FROM scan_feedback f WHERE f.slug=o.slug AND f.order_id=o.id
) AS feedback_sent`;
const staffRequestTypes = `(
  SELECT c.request_types FROM scan_staff_calls c WHERE c.slug=o.slug AND c.table_key=upper(trim(json_extract(o.body, '$.table')))
) AS request_types`;
const selectGuestOrders = `SELECT o.*, ${feedbackExists}, ${staffRequestTypes} FROM scan_orders o`;

export const photoPath = (slug, id) => `/menu/${slug}/photo/${id}`;

function menuRecord(slug, item) {
  const image = item.photo?.url?.startsWith('data:image/') ? item.photo.url : null;
  const body = image ? {...item, photo: {...item.photo, url: photoPath(slug, item.id)}} : item;
  return [slug, item.id, JSON.stringify(body), image];
}

function localQuery(database) {
  return (sql, ...args) => database.prepare(sql).all(...args);
}

function migrateLocal(database, enrich) {
  if (!database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='state'").get()) return;
  database.exec('BEGIN IMMEDIATE');
  try {
    const query = localQuery(database);
    const migrated = query("SELECT 1 FROM scan_migrations WHERE name='legacy-state'").length;
    const [legacy] = query('SELECT body FROM state WHERE id=1');
    if (legacy && !migrated) {
      for (const restaurant of enrich(JSON.parse(legacy.body))) {
        const {slug, name, salt, hash, items, orders} = restaurant;
        query(insertRestaurant, slug, name, salt ?? null, hash ?? null);
        for (const item of items) query(insertMenu, ...menuRecord(slug, item));
        for (const {id, guest, date, token, status, paidAt, ...body} of orders) {
          query(insertOrder + ' VALUES (?, ?, ?, ?, ?, ?, ?, ?)', slug, id, guest, date, Number(token), status, paidAt ?? null, JSON.stringify(body));
        }
      }
      query("INSERT INTO scan_migrations VALUES ('legacy-state')");
    }
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function tursoQueries(url, token) {
  const address = URL.canParse(url ?? '') ? new URL(url) : null;
  if (!address?.hostname || !['libsql:', 'https:'].includes(address.protocol) || address.username ||
      address.password || !['', '/'].includes(address.pathname) || address.search || address.hash) {
    throw new Error('TURSO_DATABASE_URL must be a libsql:// or https:// database origin.');
  }
  if (!token?.trim() || !/^[A-Za-z0-9._~-]+$/.test(token)) {
    throw new Error('TURSO_AUTH_TOKEN must contain a valid database token.');
  }
  const endpoint = `https://${address.host}/v2/pipeline`;
  const encode = value => value === null ? {type: 'null'} : typeof value === 'number'
    ? {type: 'integer', value: String(value)} : {type: 'text', value};

  return async statements => {
    const requests = statements.map(([sql, ...args]) => ({type: 'execute', stmt: {sql, args: args.map(encode)}}));
    requests.push({type: 'close'});
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({requests}),
    });
    if (!response.ok) throw new Error(`Turso database request failed (HTTP ${response.status}).`);
    const {results} = await response.json();
    if (results?.length !== requests.length || results.some(result => result.type !== 'ok')) {
      // Database messages can contain values from requests. Keep them out of the logs.
      throw new Error('Turso database rejected a SQL statement.');
    }
    return results.slice(0, -1).map(({response: {result}}) => result.rows.map(row => Object.fromEntries(
      row.map(({type, value}, index) => [result.cols[index].name, type === 'null' ? null : value])
    )));
  };
}

function orderFromRow({id, guest, date, token, status, paid_at, feedback_sent, request_types, body}) {
  return {...JSON.parse(body), id, guest, date, token: String(token).padStart(3, '0'), status,
    paidAt: paid_at, feedbackSent: Number(feedback_sent) === 1, requestTypes: JSON.parse(request_types ?? '[]')};
}

export async function openStorage({production, databasePath, url, token, seed, enrich}) {
  let query;
  if (production) {
    const pipeline = tursoQueries(url, token);
    await pipeline(schema.map(sql => [sql]));
    await pipeline(seed.flatMap(({slug, name, items}) => [
      [insertRestaurant, slug, name, null, null],
      ...items.map(item => [insertMenu, ...menuRecord(slug, item)]),
    ]));
    query = async (sql, ...args) => (await pipeline([[sql, ...args]]))[0];
  } else {
    const database = new DatabaseSync(databasePath || '.scan-data.sqlite');
    database.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000');
    database.exec(schema.join(';'));
    migrateLocal(database, enrich);
    query = localQuery(database);
    for (const {slug, name, items} of seed) {
      query(insertRestaurant, slug, name, null, null);
      for (const item of items) query(insertMenu, ...menuRecord(slug, item));
    }
  }

  const requestColumn = "SELECT name FROM pragma_table_info('scan_staff_calls') WHERE name='request_types'";
  if (!(await query(requestColumn)).length) {
    try {
      await query(`ALTER TABLE scan_staff_calls ADD COLUMN request_types TEXT NOT NULL DEFAULT '["staff"]'`);
    } catch (error) {
      if (!(await query(requestColumn)).length) throw error;
    }
  }

  return {
    ...notificationStorage(query),
    restaurants: () => query('SELECT slug, name FROM scan_restaurants ORDER BY rowid'),
    async restaurant(slug) {
      const [row] = await query(`SELECT r.slug, r.name, r.salt, r.hash, COALESCE(d.description, '') AS description,
        COALESCE(l.address, '') AS address, COALESCE(l.landmark, '') AS landmark, COALESCE(l.maps_url, '') AS mapsUrl,
        COALESCE(g.gstin, '') AS gstin, COALESCE(g.enabled, 0) AS gst_enabled,
        COALESCE(g.rate_basis_points, 0) AS gst_rate, COALESCE(g.inclusive, 0) AS gst_inclusive,
        COALESCE(k.prep_minutes, ?) AS prep_minutes, k.hash IS NOT NULL AS kitchen_enabled,
        COALESCE(v.review_url, '') AS reviewUrl
        FROM scan_restaurants r LEFT JOIN scan_restaurant_details d ON d.slug=r.slug
        LEFT JOIN scan_restaurant_locations l ON l.slug=r.slug
        LEFT JOIN scan_restaurant_gst g ON g.slug=r.slug
        LEFT JOIN scan_kitchen_settings k ON k.slug=r.slug
        LEFT JOIN scan_restaurant_reviews v ON v.slug=r.slug WHERE r.slug=?`, defaultPrepMinutes, slug);
      if (!row) return;
      const {gstin, gst_enabled, gst_rate, gst_inclusive, prep_minutes, kitchen_enabled, ...restaurant} = row;
      return {...restaurant, kitchenEnabled: Number(kitchen_enabled) === 1,
        prepMinutes: Number(prep_minutes), gst: {gstin, enabled: Number(gst_enabled) === 1,
        rateBasisPoints: Number(gst_rate), inclusive: Number(gst_inclusive) === 1}};
    },
    setLocalPassword: (slug, salt, hash) => query('UPDATE scan_restaurants SET salt=?, hash=? WHERE slug=?', salt, hash, slug),
    saveDescription: (slug, description) => query(`INSERT INTO scan_restaurant_details (slug, description) VALUES (?, ?)
      ON CONFLICT (slug) DO UPDATE SET description=excluded.description`, slug, description),
    saveReviewUrl: (slug, reviewUrl) => query(`INSERT INTO scan_restaurant_reviews (slug, review_url) VALUES (?, ?)
      ON CONFLICT (slug) DO UPDATE SET review_url=excluded.review_url`, slug, reviewUrl),
    saveLocation: (slug, {address, landmark, mapsUrl}) => query(`INSERT INTO scan_restaurant_locations
      (slug, address, landmark, maps_url) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET
      address=excluded.address, landmark=excluded.landmark, maps_url=excluded.maps_url`, slug, address, landmark, mapsUrl),
    saveGst: (slug, {gstin, enabled, rateBasisPoints, inclusive}) => query(`INSERT INTO scan_restaurant_gst
      (slug, gstin, enabled, rate_basis_points, inclusive) VALUES (?, ?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET
      gstin=excluded.gstin, enabled=excluded.enabled, rate_basis_points=excluded.rate_basis_points, inclusive=excluded.inclusive`,
    slug, gstin, Number(enabled), rateBasisPoints, Number(inclusive)),
    saveKitchen: (slug, minutes, salt, hash) => query(`INSERT INTO scan_kitchen_settings
      (slug, prep_minutes, salt, hash) VALUES (?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET
      prep_minutes=excluded.prep_minutes, salt=COALESCE(excluded.salt, scan_kitchen_settings.salt),
      hash=COALESCE(excluded.hash, scan_kitchen_settings.hash)`, slug, minutes, salt, hash),
    async kitchenCredentials(slug) {
      return (await query('SELECT slug, salt, hash FROM scan_kitchen_settings WHERE slug=? AND hash IS NOT NULL', slug))[0];
    },
    disableKitchen: slug => query('UPDATE scan_kitchen_settings SET salt=NULL, hash=NULL WHERE slug=?', slug),
    async paymentSettings(slug) {
      const [row] = await query('SELECT upi_qr, cashier_hash IS NOT NULL AS cashier_enabled FROM scan_payment_settings WHERE slug=?', slug);
      return {upiQr: row?.upi_qr || '', cashierEnabled: Number(row?.cashier_enabled) === 1};
    },
    async cashierCredentials(slug) {
      return (await query(`SELECT slug, cashier_salt AS salt, cashier_hash AS hash FROM scan_payment_settings
        WHERE slug=? AND cashier_hash IS NOT NULL`, slug))[0];
    },
    savePaymentSettings: (slug, qr, salt, hash) => query(`INSERT INTO scan_payment_settings
      (slug, upi_qr, cashier_salt, cashier_hash) VALUES (?, COALESCE(?, ''), ?, ?)
      ON CONFLICT (slug) DO UPDATE SET upi_qr=COALESCE(?, scan_payment_settings.upi_qr),
      cashier_salt=COALESCE(excluded.cashier_salt, scan_payment_settings.cashier_salt),
      cashier_hash=COALESCE(excluded.cashier_hash, scan_payment_settings.cashier_hash)`, slug, qr, salt, hash, qr),
    disableCashier: slug => query('UPDATE scan_payment_settings SET cashier_salt=NULL, cashier_hash=NULL WHERE slug=?', slug),
    async menu(slug) {
      return (await query('SELECT body FROM scan_menu WHERE slug=? ORDER BY rowid', slug)).map(({body}) => JSON.parse(body));
    },
    saveItem(slug, item, image) {
      const record = menuRecord(slug, item);
      return query(`INSERT INTO scan_menu (slug, id, body, image) VALUES (?, ?, ?, ?)
        ON CONFLICT (slug, id) DO UPDATE SET
          body=json_patch(CASE WHEN ? THEN excluded.body
            ELSE json_set(excluded.body, '$.photo', json_extract(scan_menu.body, '$.photo')) END,
            CASE WHEN json_extract(scan_menu.body, '$.soldOut') THEN '{"soldOut":true}' ELSE '{}' END),
          image=CASE WHEN ? THEN excluded.image ELSE scan_menu.image END`,
      ...record.slice(0, 3), image ?? null, item.photo !== undefined ? 1 : 0, image !== undefined ? 1 : 0);
    },
    setSoldOut: (slug, id, soldOut) => query(`UPDATE scan_menu SET body=json_set(body, '$.soldOut', json(?))
      WHERE slug=? AND id=?`, JSON.stringify(soldOut), slug, id),
    async photo(slug, id) {
      return (await query('SELECT image FROM scan_menu WHERE slug=? AND id=?', slug, id))[0]?.image;
    },
    activateTableCode: (slug, table, digest, seconds) => query(`INSERT INTO scan_table_codes
      (slug, table_key, code_digest, expires_at) VALUES (?, upper(?), ?, unixepoch()+?)
      ON CONFLICT (slug, table_key) DO UPDATE SET code_digest=excluded.code_digest, expires_at=excluded.expires_at`,
    slug, table, digest, seconds),
    async tableCodeIsActive(slug, table, digest) {
      return (await query(activeTableCode, slug, table, digest)).length > 0;
    },
    async addOrder(slug, {id, guest, date, status, ...body}, itemIds, tableCodeDigest) {
      const rows = await query(`${insertOrder}
        SELECT ?, ?, ?, ?, (SELECT COALESCE(MAX(token), 0) + 1 FROM scan_orders WHERE slug=? AND date=?), ?, NULL, ?
        WHERE (?='' OR EXISTS (${activeTableCode})) AND NOT EXISTS (
          SELECT 1 FROM json_each(?) i WHERE NOT EXISTS (
            SELECT 1 FROM scan_menu m WHERE m.slug=? AND m.id=i.value
              AND json_extract(m.body, '$.active')=1 AND NOT COALESCE(json_extract(m.body, '$.soldOut'), 0)
          )
        ) RETURNING id`, slug, id, guest, date, slug, date, status, JSON.stringify(body),
      body.table, slug, body.table, tableCodeDigest, JSON.stringify(itemIds), slug);
      return rows.length > 0;
    },
    async settleBill(slug, anchorId, snapshot, payment) {
      const rows = await query(`WITH anchor AS (
        SELECT id, date, upper(trim(COALESCE(json_extract(body, '$.table'), ''))) AS table_key
        FROM scan_orders WHERE slug=? AND id=? AND paid_at IS NULL
      ), open_bill AS MATERIALIZED (
        SELECT o.id, json_extract(o.body, '$.total') AS total FROM scan_orders o CROSS JOIN anchor a
        WHERE o.slug=? AND o.paid_at IS NULL AND (
          (a.table_key='' AND o.id=a.id) OR
          (a.table_key<>'' AND o.date=a.date AND upper(trim(json_extract(o.body, '$.table')))=a.table_key)
        )
      ), settlement AS MATERIALIZED (
        SELECT json_object('id', ?, 'method', ?, 'amount', sum(total), 'paidAt', ?) AS payment,
          group_concat(id, ',') AS snapshot FROM (SELECT id, total FROM open_bill ORDER BY id)
      ) UPDATE scan_orders SET paid_at=?, body=json_set(body, '$.payment', json((SELECT payment FROM settlement)))
        WHERE slug=? AND paid_at IS NULL AND id IN (SELECT id FROM open_bill)
          AND (SELECT snapshot FROM settlement)=?
          AND (? <> 'upi-qr' OR EXISTS (SELECT 1 FROM scan_payment_settings WHERE slug=? AND upi_qr<>''))
        RETURNING id`, slug, anchorId, slug, payment.id, payment.method, payment.paidAt, payment.paidAt, slug, snapshot, payment.method, slug);
      return rows.length > 0;
    },
    advanceOrder: (slug, id, now, currentStatus) => query(`UPDATE scan_orders SET status=CASE status
      WHEN 'Received' THEN 'Preparing' WHEN 'Preparing' THEN 'Ready' ELSE 'Served' END,
      body=CASE WHEN status='Preparing' THEN json_set(body, '$.readyAt', COALESCE(json_extract(body, '$.readyAt'), ?)) ELSE body END
      WHERE slug=? AND id=? AND status=COALESCE(?, status) AND status IN ('Received', 'Preparing', 'Ready')`, now, slug, id, currentStatus),
    async callStaff(slug, orderId, guest, alertId, type) {
      const [call] = await query(`INSERT INTO scan_staff_calls (id, slug, table_key, order_id, request_types)
        SELECT ?, slug, upper(trim(json_extract(body, '$.table'))), id, json_array(?) FROM scan_orders
        WHERE slug=? AND id=? AND guest=? AND (?<>'bill' OR paid_at IS NULL)
          AND (status IN ('Received', 'Preparing', 'Ready') OR (?='bill' AND status='Served'))
          AND length(trim(json_extract(body, '$.table'))) > 0
        ON CONFLICT (slug, table_key) DO UPDATE SET request_types=CASE WHEN EXISTS (
          SELECT 1 FROM json_each(scan_staff_calls.request_types) WHERE value=?
        ) THEN scan_staff_calls.request_types ELSE json_insert(scan_staff_calls.request_types, '$[#]', ?) END
        RETURNING id`, alertId, type, slug, orderId, guest, type, type, type, type);
      return Boolean(call);
    },
    staffAlerts: slug => query(`SELECT c.id, c.request_types, o.token, json_extract(o.body, '$.table') AS table_number
      FROM scan_staff_calls c JOIN scan_orders o ON o.slug=c.slug AND o.id=c.order_id
      WHERE c.slug=? ORDER BY c.rowid`, slug),
    async acknowledgeStaffAlert(slug, id, requestTypes) {
      const [alert] = await query(`DELETE FROM scan_staff_calls WHERE slug=? AND id=?
        AND request_types=COALESCE(?, request_types) RETURNING id`, slug, id, requestTypes);
      return Boolean(alert);
    },
    async hasStaffAlert(slug, id) {
      return (await query('SELECT 1 FROM scan_staff_calls WHERE slug=? AND id=?',slug,id)).length > 0;
    },
    async ownerOrders(slug) {
      return (await query('SELECT * FROM scan_orders WHERE slug=? ORDER BY rowid', slug)).map(orderFromRow);
    },
    async kitchenOrders(slug) {
      const orders = await query(`SELECT id, date, token, status, json_extract(body, '$.table') AS table_number,
        json_extract(body, '$.lines') AS lines, json_extract(body, '$.estimatedReadyAt') AS estimated_ready_at
        FROM scan_orders WHERE slug=? AND status IN ('Received', 'Preparing', 'Ready') ORDER BY rowid`, slug);
      return orders.map(row => ({id: row.id, date: row.date, token: String(row.token).padStart(3, '0'),
        status: row.status, table: row.table_number, lines: JSON.parse(row.lines), estimatedReadyAt: row.estimated_ready_at}));
    },
    async setOrderStatus(slug, id, status, now, owner = false) {
      const [changed] = await query(`UPDATE scan_orders SET status=?,
        body=CASE WHEN ?='Ready' THEN json_set(body, '$.readyAt', COALESCE(json_extract(body, '$.readyAt'), ?)) ELSE body END
        WHERE slug=? AND id=? AND (
          status=? OR (?='Served' AND status='Ready') OR ((?<>'Served' OR ?=1) AND status IN ('Received', 'Preparing'))
        ) RETURNING id`, status, status, now, slug, id, status, status, status, Number(owner));
      return Boolean(changed);
    },
    async setKitchenEstimate(slug, id, readyAt) {
      const [changed] = await query(`UPDATE scan_orders SET body=json_set(body, '$.estimatedReadyAt', ?)
        WHERE slug=? AND id=? AND status IN ('Received', 'Preparing') RETURNING id`, readyAt, slug, id);
      return Boolean(changed);
    },
    async guestOrders(slug, guest) {
      return (await query(selectGuestOrders + ' WHERE o.slug=? AND o.guest=? ORDER BY o.rowid DESC', slug, guest)).map(orderFromRow);
    },
    async guestOrder(slug, guest, id) {
      const [row] = await query(selectGuestOrders + ' WHERE o.slug=? AND o.guest=? AND o.id=?', slug, guest, id);
      return row && orderFromRow(row);
    },
    async setPaymentLocation(slug, guest, id, location) {
      const [updated] = await query(`UPDATE scan_orders SET body=json_set(body, '$.paymentLocation', ?)
        WHERE slug=? AND guest=? AND id=? AND paid_at IS NULL
          AND length(trim(json_extract(body, '$.table'))) > 0 RETURNING id`, location, slug, guest, id);
      return Boolean(updated);
    },
    async guestProgress(slug, guest, id) {
      const args = id ? [slug, guest, id] : [slug, guest];
      const orders = await query(`SELECT o.id, o.status, json_extract(o.body, '$.estimatedReadyAt') AS ready_at,
        json_extract(o.body, '$.table') AS table_number, o.paid_at, json_extract(o.body, '$.payment') AS payment,
        json_extract(o.body, '$.total') AS total, ${feedbackExists}, ${staffRequestTypes}
        FROM scan_orders o WHERE o.slug=? AND o.guest=?` + (id ? ' AND o.id=?' : ''), ...args);
      return orders.map(row => ({id: row.id, status: row.status, estimatedReadyAt: row.ready_at, table: row.table_number,
        paidAt: row.paid_at, total: Number(row.total), payment: row.payment && JSON.parse(row.payment),
        feedbackSent: Number(row.feedback_sent) === 1, requestTypes: JSON.parse(row.request_types ?? '[]')}));
    },
    async submitFeedback(slug, guest, id, {foodQuality, experience, comment}) {
      const [inserted] = await query(`INSERT INTO scan_feedback (slug, order_id, food_quality, experience, comment)
        SELECT slug, id, ?, ?, ? FROM scan_orders WHERE slug=? AND guest=? AND id=? AND status='Served'
        ON CONFLICT (slug, order_id) DO NOTHING RETURNING order_id`, foodQuality, experience, comment, slug, guest, id);
      return Boolean(inserted);
    },
    ownerFeedback: slug => query(`SELECT o.date, o.token, f.food_quality AS foodQuality, f.experience, f.comment
      FROM scan_feedback f JOIN scan_orders o ON o.slug=f.slug AND o.id=f.order_id
      WHERE f.slug=? ORDER BY f.rowid DESC`, slug),
  };
}
