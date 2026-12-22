import { DatabaseSync } from 'node:sqlite';

const schema = [
  'CREATE TABLE IF NOT EXISTS scan_restaurants (slug TEXT PRIMARY KEY, name TEXT NOT NULL, salt TEXT, hash TEXT)',
  `CREATE TABLE IF NOT EXISTS scan_menu (
    slug TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, image TEXT,
    PRIMARY KEY (slug, id)
  )`,
  `CREATE TABLE IF NOT EXISTS scan_orders (
    slug TEXT NOT NULL, id TEXT NOT NULL, guest TEXT NOT NULL, date TEXT NOT NULL,
    token INTEGER NOT NULL, status TEXT NOT NULL, paid_at TEXT, body TEXT NOT NULL,
    PRIMARY KEY (slug, id), UNIQUE (slug, date, token)
  )`,
  'CREATE INDEX IF NOT EXISTS scan_guest_orders ON scan_orders (slug, guest)',
  'CREATE TABLE IF NOT EXISTS scan_migrations (name TEXT PRIMARY KEY)',
];

const insertRestaurant = 'INSERT OR IGNORE INTO scan_restaurants (slug, name, salt, hash) VALUES (?, ?, ?, ?)';
const insertMenu = 'INSERT OR IGNORE INTO scan_menu (slug, id, body, image) VALUES (?, ?, ?, ?)';
const insertOrder = `INSERT INTO scan_orders (slug, id, guest, date, token, status, paid_at, body)`;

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

function orderFromRow({id, guest, date, token, status, paid_at, body}) {
  return {...JSON.parse(body), id, guest, date, token: String(token).padStart(3, '0'), status, paidAt: paid_at};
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

  return {
    restaurants: () => query('SELECT slug, name FROM scan_restaurants ORDER BY rowid'),
    async restaurant(slug) {
      return (await query('SELECT slug, name, salt, hash FROM scan_restaurants WHERE slug=?', slug))[0];
    },
    setLocalPassword: (slug, salt, hash) => query('UPDATE scan_restaurants SET salt=?, hash=? WHERE slug=?', salt, hash, slug),
    async menu(slug) {
      return (await query('SELECT body FROM scan_menu WHERE slug=? ORDER BY rowid', slug)).map(({body}) => JSON.parse(body));
    },
    saveItem(slug, item, image) {
      const record = menuRecord(slug, item);
      return query(`INSERT INTO scan_menu (slug, id, body, image) VALUES (?, ?, ?, ?)
        ON CONFLICT (slug, id) DO UPDATE SET
          body=CASE WHEN ? THEN excluded.body ELSE json_set(excluded.body, '$.photo', json_extract(scan_menu.body, '$.photo')) END,
          image=CASE WHEN ? THEN excluded.image ELSE scan_menu.image END`,
      ...record.slice(0, 3), image ?? null, item.photo !== undefined ? 1 : 0, image !== undefined ? 1 : 0);
    },
    async photo(slug, id) {
      return (await query('SELECT image FROM scan_menu WHERE slug=? AND id=?', slug, id))[0]?.image;
    },
    addOrder(slug, {id, guest, date, status, ...body}) {
      return query(`${insertOrder}
        SELECT ?, ?, ?, ?, COALESCE(MAX(token), 0) + 1, ?, NULL, ? FROM scan_orders WHERE slug=? AND date=?`,
      slug, id, guest, date, status, JSON.stringify(body), slug, date);
    },
    markPaid: (slug, id, date) => query('UPDATE scan_orders SET paid_at=? WHERE slug=? AND id=? AND paid_at IS NULL', date, slug, id),
    advanceOrder: (slug, id) => query(`UPDATE scan_orders SET status=CASE status
      WHEN 'Received' THEN 'Preparing' WHEN 'Preparing' THEN 'Ready' ELSE 'Served' END WHERE slug=? AND id=?`, slug, id),
    async ownerOrders(slug) {
      return (await query('SELECT * FROM scan_orders WHERE slug=? ORDER BY rowid', slug)).map(orderFromRow);
    },
    async guestOrders(slug, guest) {
      return (await query('SELECT * FROM scan_orders WHERE slug=? AND guest=? ORDER BY rowid DESC', slug, guest)).map(orderFromRow);
    },
    async guestOrder(slug, guest, id) {
      const [row] = await query('SELECT * FROM scan_orders WHERE slug=? AND guest=? AND id=?', slug, guest, id);
      return row && orderFromRow(row);
    },
  };
}
