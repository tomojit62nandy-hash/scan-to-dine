export const notificationSchema = [
  `CREATE TABLE IF NOT EXISTS scan_whatsapp_settings (
    slug TEXT PRIMARY KEY REFERENCES scan_restaurants(slug), recipient TEXT NOT NULL, summary_time TEXT NOT NULL,
    enabled INTEGER NOT NULL, enabled_at TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS scan_whatsapp_outbox (
    slug TEXT NOT NULL, kind TEXT NOT NULL, reference TEXT NOT NULL,
    recipient TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0, delivered_at INTEGER,
    PRIMARY KEY (slug, kind, reference)
  )`,
  `CREATE INDEX IF NOT EXISTS scan_whatsapp_pending ON scan_whatsapp_outbox (available_at, lease_until)
    WHERE delivered_at IS NULL`,
  `CREATE TRIGGER IF NOT EXISTS scan_queue_whatsapp_order AFTER INSERT ON scan_orders
    WHEN json_extract(NEW.body, '$.createdAt') IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO scan_whatsapp_outbox (slug, kind, reference, recipient, revision, payload)
      SELECT NEW.slug, 'new_order', NEW.id, s.recipient, s.revision,
        json_object('restaurant', r.name, 'orderToken', printf('%03d', NEW.token),
          'table', COALESCE(json_extract(NEW.body, '$.table'), ''))
      FROM scan_whatsapp_settings s JOIN scan_restaurants r ON r.slug=s.slug
      WHERE s.slug=NEW.slug AND s.enabled=1;
    END`,
];

const dayMillis = 86400000;
const indiaOffset = 330 * 60000;

export function notificationStorage(query) {
  return {
    async whatsappSettings(slug) {
      const [row] = await query('SELECT recipient, summary_time, enabled FROM scan_whatsapp_settings WHERE slug=?', slug);
      return row ? {recipient:row.recipient, summaryTime:row.summary_time, enabled:Number(row.enabled) === 1} :
        {recipient:'', summaryTime:'22:00', enabled:false};
    },
    saveWhatsapp(slug, {recipient, summaryTime, enabled}, now) {
      return query(`INSERT INTO scan_whatsapp_settings (slug, recipient, summary_time, enabled, enabled_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (slug) DO UPDATE SET
          revision=revision+(excluded.recipient<>recipient OR excluded.enabled<>enabled),
          enabled_at=CASE WHEN excluded.recipient<>recipient OR excluded.enabled<>enabled THEN excluded.enabled_at ELSE enabled_at END,
          recipient=excluded.recipient, summary_time=excluded.summary_time, enabled=excluded.enabled`,
      slug, recipient, summaryTime, Number(enabled), now);
    },
    async enqueueSalesSummaries(now) {
      const indiaNow = new Date(now + indiaOffset);
      indiaNow.setUTCHours(0, 0, 0, 0);
      const dates = [1, 0].map(daysAgo => {
        const midnight = indiaNow.getTime() - daysAgo * dayMillis;
        return {midnight, date:new Date(midnight).toISOString().slice(0, 10)};
      });
      const settings = await query(`SELECT s.*, r.name FROM scan_whatsapp_settings s
        JOIN scan_restaurants r ON r.slug=s.slug WHERE s.enabled=1 AND (
          SELECT COUNT(*) FROM scan_whatsapp_outbox o WHERE o.slug=s.slug AND o.kind='daily_sales'
            AND o.reference IN (?, ?)
        )<2`, ...dates.map(entry => entry.date));
      for (const row of settings) {
        const [hours, minutes] = row.summary_time.split(':').map(Number);
        for (const {midnight, date} of dates) {
          const due = midnight - indiaOffset + (hours * 60 + minutes) * 60000;
          if (now < due || Date.parse(row.enabled_at) > due) continue;
          const utcStart = new Date(midnight - indiaOffset).toISOString();
          await query(`INSERT OR IGNORE INTO scan_whatsapp_outbox (slug, kind, reference, recipient, revision, payload)
            SELECT s.slug, 'daily_sales', ?, s.recipient, s.revision,
              json_object('restaurant', ?, 'date', ?, 'totalPaise', COALESCE((
                SELECT SUM(json_extract(o.body, '$.total')) FROM scan_orders o
                WHERE o.slug=s.slug AND o.paid_at>=? AND o.paid_at<=?
              ), 0))
            FROM scan_whatsapp_settings s WHERE s.slug=? AND s.enabled=1 AND s.revision=?
              AND s.summary_time=?`, date, row.name, date, utcStart, new Date(due).toISOString(),
          row.slug, Number(row.revision), row.summary_time);
        }
      }
    },
    async claimWhatsapp(now, lease) {
      const [event] = await query(`UPDATE scan_whatsapp_outbox SET attempts=attempts+1, lease_until=?
        WHERE (slug, kind, reference) = (
          SELECT o.slug, o.kind, o.reference FROM scan_whatsapp_outbox o
          JOIN scan_whatsapp_settings s ON s.slug=o.slug AND s.enabled=1 AND s.revision=o.revision
          WHERE o.delivered_at IS NULL AND o.available_at<=? AND o.lease_until<=?
          ORDER BY o.available_at, o.rowid LIMIT 1
        ) RETURNING slug, kind, reference, recipient, payload, attempts`, lease, now, now);
      return event;
    },
    recordWhatsappResult(event, lease, deliveredAt, availableAt) {
      return query(`UPDATE scan_whatsapp_outbox SET delivered_at=?, available_at=?, lease_until=0
        WHERE slug=? AND kind=? AND reference=? AND lease_until=?`,
      deliveredAt, availableAt, event.slug, event.kind, event.reference, lease);
    },
  };
}

export function whatsappProvider(env) {
  const address = env.SCAN_WHATSAPP_PROVIDER_URL;
  const token = env.SCAN_WHATSAPP_PROVIDER_TOKEN;
  if (!address && !token) return null;
  const url = URL.canParse(address ?? '') ? new URL(address) : null;
  const testLoopback = env.NODE_ENV === 'test' && url?.protocol === 'http:' && url.hostname === '127.0.0.1';
  if (!url || (url.protocol !== 'https:' && !testLoopback) || url.username || url.password || url.hash || !token?.trim()) {
    throw new Error('Configure SCAN_WHATSAPP_PROVIDER_URL (HTTPS) and SCAN_WHATSAPP_PROVIDER_TOKEN together.');
  }
  return async event => {
    const response = await fetch(url, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{Authorization:`Bearer ${token}`, 'Content-Type':'application/json',
        'Idempotency-Key':[`scantodine`, event.slug, event.kind, event.reference].join(':')},
      body:JSON.stringify({to:event.recipient, template:event.kind, parameters:JSON.parse(event.payload)}),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('WhatsApp provider did not accept the message.');
  };
}

export function startWhatsappWorker(store, provider, {clock = Date.now, interval = 30000, retryBase = 15000} = {}) {
  if (!provider) return null;
  let running;
  async function processOutbox() {
    await store.enqueueSalesSummaries(clock());
    for (let count = 0; count < 20; count++) {
      const now = clock();
      const lease = now + 60000;
      const event = await store.claimWhatsapp(now, lease);
      if (!event) break;
      let deliveredAt = null;
      let availableAt = now;
      try {
        await provider(event);
        deliveredAt = clock();
      } catch {
        availableAt = clock() + Math.min(3600000, retryBase * 2 ** Math.min(Number(event.attempts) - 1, 8));
      }
      await store.recordWhatsappResult(event, lease, deliveredAt, availableAt);
    }
  }
  function run() {
    running ??= processOutbox().finally(() => { running = null; });
    return running;
  }
  function kick() {
    run().catch(() => console.error('WhatsApp outbox could not be processed. It will retry.'));
  }
  const timer = setInterval(kick, interval);
  timer.unref();
  return {kick, run, stop:() => clearInterval(timer)};
}
