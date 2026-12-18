import { start } from './fake-api.mjs';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const srv = await start();
const p = spawn('node', ['mcp.mjs'], { env: { ...process.env, VERCEL_API_URL: `http://127.0.0.1:${srv.address().port}`, VERCEL_TOKEN: 't', VERCEL_TEAM_ID: 'team_acme000000000000000001', HOME: '/nonexistent' } });
let buf = ''; const got = {};
p.stdout.on('data', (d) => { buf += d; for (const l of buf.split('\n').slice(0, -1)) { const j = JSON.parse(l); got[j.id] = j; } buf = buf.split('\n').pop(); });
const send = (o) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
send({ method: 'notifications/initialized' });
send({ id: 2, method: 'tools/list' });
send({ id: 3, method: 'tools/call', params: { name: 'vercel_projects', arguments: {} } });
send({ id: 4, method: 'tools/call', params: { name: 'vercel_inventory', arguments: { projectId: 'shop-web' } } });
send({ id: 5, method: 'tools/call', params: { name: 'vercel_compose', arguments: { projectId: 'shop-web' } } });
send({ id: 6, method: 'tools/call', params: { name: 'vercel_terraform', arguments: { projectId: 'shop-web' } } });
await new Promise((r) => setTimeout(r, 4000));
try {
  const tools = got[2].result.tools.map((t) => t.name);
  console.log('tools:', tools.join(', '));
  assert.deepEqual(tools.sort(), ['vercel_compose', 'vercel_inventory', 'vercel_projects', 'vercel_terraform']);
  for (const id of [3, 4, 5, 6]) {
    const t = got[id].result.content[0].text;
    const leak = /FAKE0|hunter2/.test(t);
    console.log(id, got[id].result.isError ? 'ERROR ' + t : `ok ${t.length} chars, leaks secret: ${leak}`);
    assert.ok(!got[id].result.isError && !leak);
  }
  console.log('mcp smoke: ok');
} finally {
  p.kill(); srv.close();
}
