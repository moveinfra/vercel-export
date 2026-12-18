// Fake Vercel REST API with a typical project (Next.js app from GitHub, Postgres and Redis from the
// Marketplace, a Blob store, a cron job, custom domains), for tests. Shapes follow openapi.vercel.sh.
import { createServer } from 'node:http';

const now = 1765360800000; // 2025-12-10
const project = {
  id: 'prj_shopweb0000000000000000001', name: 'shop-web', accountId: 'team_acme000000000000000001',
  framework: 'nextjs', nodeVersion: '22.x', rootDirectory: 'apps/web', buildCommand: 'pnpm turbo build --filter web', installCommand: 'pnpm install',
  outputDirectory: null, devCommand: null, commandForIgnoringBuildStep: null, serverlessFunctionRegion: 'fra1', directoryListing: false,
  createdAt: 1740787200000, updatedAt: now,
  link: { type: 'github', org: 'acme', repo: 'shop-web', repoId: 123, productionBranch: 'main', deployHooks: [], createdAt: 1740787200000 },
  resourceConfig: { fluid: true, functionDefaultTimeout: 60, functionDefaultRegions: ['fra1'] },
  defaultResourceConfig: {}, deploymentExpiration: {}, alias: [],
  crons: { enabledAt: 1740787200000, disabledAt: null, updatedAt: now, deploymentId: 'dpl_1', definitions: [{ host: 'shop-web.vercel.app', path: '/api/cron/digest', schedule: '0 7 * * *' }] },
  targets: { production: { id: 'dpl_1', readyState: 'READY', createdAt: now, target: 'production', url: 'shop-web-abc.vercel.app' } },
  latestDeployments: [{ id: 'dpl_2', readyState: 'READY', createdAt: now, target: null }],
};
const docs = { id: 'prj_docs0000000000000000000002', name: 'docs', framework: 'docusaurus-2', nodeVersion: '20.x', outputDirectory: 'build', createdAt: 1740787200000, updatedAt: now,
  link: { type: 'gitlab', projectNamespace: 'acme', projectName: 'docs', projectUrl: 'https://gitlab.com/acme/docs', productionBranch: 'main' } };
const all = ['production', 'preview', 'development'];
const env = (o) => ({ type: 'plain', target: all, gitBranch: null, configurationId: null, contentHint: null, createdAt: now, updatedAt: now, ...o });
const envs = [
  env({ id: 'env01', key: 'LOG_LEVEL', value: 'info', target: ['production'] }),
  env({ id: 'env02', key: 'LOG_LEVEL', value: 'debug', target: ['preview', 'development'] }),
  env({ id: 'env03', key: 'FEATURE_REVIEWS', value: 'true' }),
  env({ id: 'env04', key: 'ADMIN', value: 'hunter2', target: ['production'] }),
  env({ id: 'env05', key: 'SESSION_SECRET', value: 'FAKE0secret0value0for0tests', target: ['production', 'preview'] }),
  // Encrypted values come back as ciphertext without decrypt; the exporter must never use them.
  env({ id: 'env06', key: 'STRIPE_SECRET_KEY', type: 'encrypted', value: 'FAKE0ciphertext0never0shown0anywhere', target: ['production'] }),
  env({ id: 'env07', key: 'CRON_SECRET', type: 'sensitive', value: '', target: ['production'] }),
  env({ id: 'env08', key: 'NEXT_PUBLIC_API_BASE', value: 'https://api-preview.acme.shop', target: ['preview'], gitBranch: 'staging' }),
  env({ id: 'env09', key: 'POSTGRES_URL', type: 'encrypted', value: 'FAKE0pg0url0ciphertext000000', configurationId: 'icfg_neon1', contentHint: { type: 'postgres-url', storeId: 'store_pg1' } }),
  env({ id: 'env10', key: 'POSTGRES_PASSWORD', type: 'encrypted', value: 'FAKE0pg0password0ciphertext', configurationId: 'icfg_neon1', contentHint: { type: 'postgres-password', storeId: 'store_pg1' } }),
  env({ id: 'env11', key: 'KV_URL', type: 'encrypted', value: 'FAKE0kv0url0ciphertext000000', configurationId: 'icfg_upstash1', contentHint: { type: 'redis-url', storeId: 'store_kv1' } }),
  env({ id: 'env12', key: 'KV_REST_API_TOKEN', type: 'encrypted', value: 'FAKE0kv0token0ciphertext0000', configurationId: 'icfg_upstash1', contentHint: { type: 'redis-rest-api-token', storeId: 'store_kv1' } }),
  env({ id: 'env13', key: 'BLOB_READ_WRITE_TOKEN', type: 'encrypted', value: 'FAKE0blob0token0ciphertext000', contentHint: { type: 'blob-read-write-token', storeId: 'store_blob1' } }),
  env({ id: 'env14', key: 'VERCEL_URL', type: 'system', value: '', target: all }),
];
const domains = [
  { name: 'shop-web.vercel.app', apexName: 'vercel.app', projectId: project.id, redirect: null, redirectStatusCode: null, gitBranch: null, customEnvironmentId: null, verified: true, createdAt: 1740787200000 },
  { name: 'www.acme.shop', apexName: 'acme.shop', projectId: project.id, redirect: null, redirectStatusCode: null, gitBranch: null, customEnvironmentId: null, verified: true, createdAt: 1740787200001 },
  { name: 'acme.shop', apexName: 'acme.shop', projectId: project.id, redirect: 'www.acme.shop', redirectStatusCode: 308, gitBranch: null, customEnvironmentId: null, verified: true, createdAt: 1740787200002 },
  { name: 'staging.acme.shop', apexName: 'acme.shop', projectId: project.id, redirect: null, redirectStatusCode: null, gitBranch: 'staging', customEnvironmentId: null, verified: true, createdAt: 1740787200003 },
];

export function start(port = 0) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      const u = new URL(req.url, 'http://x');
      const send = (code, body) => { rsp.writeHead(code, { 'content-type': 'application/json' }); rsp.end(JSON.stringify(body)); };
      if (req.method !== 'GET') return send(405, { error: { code: 'method', message: 'read-only test server' } });
      if (!/^Bearer .+/.test(req.headers.authorization || '')) return send(403, { error: { code: 'forbidden', message: 'Not authorized' } });
      if (u.searchParams.has('decrypt')) return send(400, { error: { code: 'bad_request', message: 'decrypt must never be requested' } });
      const p = u.pathname;
      const byId = (x) => [project, docs].find((q) => q.id === decodeURIComponent(x) || q.name === decodeURIComponent(x));
      let m;
      if (p === '/v10/projects') {
        // two pages, to exercise pagination
        if (u.searchParams.get('until')) return send(200, { projects: [docs], pagination: { count: 1, next: null, prev: null } });
        return send(200, { projects: [project], pagination: { count: 1, next: 1740787200000, prev: null } });
      }
      if ((m = p.match(/^\/v9\/projects\/([^/]+)$/))) return byId(m[1]) ? send(200, byId(m[1])) : send(404, { error: { code: 'not_found', message: 'Project not found' } });
      if ((m = p.match(/^\/v10\/projects\/([^/]+)\/env$/))) return send(200, { envs: byId(m[1]) === project ? envs : [] });
      if ((m = p.match(/^\/v9\/projects\/([^/]+)\/domains$/))) return send(200, { domains: byId(m[1]) === project ? domains : [], pagination: { count: 4, next: null, prev: null } });
      if ((m = p.match(/^\/v9\/projects\/([^/]+)\/custom-environments$/))) return send(200, { environments: [] });
      if ((m = p.match(/^\/v2\/teams\/([^/]+)$/))) return send(200, { id: m[1], slug: 'acme', name: 'Acme' });
      send(404, { error: { code: 'not_found', message: `no route ${p}` } });
    }).listen(port, () => res(srv));
  });
}
