import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const entrypoint = fileURLToPath(new URL('../../server.js', import.meta.url));

export const makePassword = () => randomBytes(16).toString('hex');

export async function startReleaseServer(database, password, overrides = {}) {
  const child = spawn(process.execPath, [entrypoint], {
    env:{...process.env, PORT:'0', HOST:'127.0.0.1', NODE_ENV:'test', SCAN_ORIGIN:'',
      SCAN_DB:database, SCAN_DEMO_PASSWORD:password, SCAN_WHATSAPP_PROVIDER_URL:'',
      SCAN_WHATSAPP_PROVIDER_TOKEN:'', SCAN_WHATSAPP_SCHEDULER_TOKEN:'', ...overrides},
    stdio:['ignore','pipe','pipe'], windowsHide:true,
  });
  const exit = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({input:child.stdout});
  async function stop() {
    if (child.exitCode === null) child.kill();
    await exit;
  }
  try {
    const [line] = await Promise.race([
      once(lines, 'line', {signal:AbortSignal.timeout(7000)}),
      exit.then(([code]) => { throw new Error(`Test server exited with ${code}: ${stderr}`); }),
    ]);
    const port = /^ScanToDine listening on port (\d+)$/.exec(line)?.[1];
    if (!port) throw new Error('Unexpected startup output');
    return {url:`http://127.0.0.1:${port}`, stop};
  } catch (error) {
    await stop();
    throw error;
  } finally {
    lines.close();
  }
}
