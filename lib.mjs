// Read a Vercel project through the REST API and turn it into an inventory you can read, diff,
// or use as the starting point of a move to another host.
// Read-only: every call below is a GET. Nothing is created, changed or deleted on Vercel.
// Values of encrypted, sensitive and secret variables are never requested (no decrypt calls).

import { readFileSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { maskVars, dbImage, plainSafe, ref, secret, tfName, slug, HIDDEN } from 'paas-export-core';
import { createRequire } from 'node:module';
const VERSION = createRequire(import.meta.url)('./package.json').version;

export const API = (process.env.VERCEL_API_URL || 'https://api.vercel.com').replace(/\/$/, '');
const TEAM = () => process.env.VERCEL_TEAM_ID || process.env.VERCEL_ORG_ID || null;

// Token lookup:
//   VERCEL_TOKEN        token from vercel.com/account/tokens (the name the Vercel CLI reads)
//   auth.json of the Vercel CLI after `vercel login`
export function token() {
  if (process.env.VERCEL_TOKEN) return process.env.VERCEL_TOKEN;
  const files = platform() === 'darwin'
    ? [`${homedir()}/Library/Application Support/com.vercel.cli/auth.json`]
    : [`${process.env.XDG_DATA_HOME || `${homedir()}/.local/share`}/com.vercel.cli/auth.json`];
  for (const f of files) {
    if (!existsSync(f)) continue;
    try {
      const t = JSON.parse(readFileSync(f, 'utf8'))?.token;
      if (t) return t;
    } catch {}
  }
  throw new Error('No Vercel token. Set VERCEL_TOKEN (vercel.com/account/tokens) or run `vercel login`. For a team, also set VERCEL_TEAM_ID.');
}

export async function get(path, query = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
  if (TEAM()) u.searchParams.set('teamId', TEAM());
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token()}`, 'user-agent': 'vercel-export' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Vercel API ${path}: ${body?.error?.message || `HTTP ${res.status}`}`);
  return body;
}

// Lists with { <key>: [...], pagination: { next } }: the next page is ?until=<next>.
async function all(path, key, query = {}) {
  const out = [];
  let until;
  for (let i = 0; i < 100; i++) {
    const b = await get(path, { limit: 100, ...query, until });
    out.push(...(b[key] || []));
    until = b.pagination?.next;
    if (!until) break;
  }
  return out;
}

export async function listProjects() {
  const ps = await all('/v10/projects', 'projects');
  return ps.map((p) => ({ id: p.id, name: p.name, workspace: TEAM() }));
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const targetsOf = (e) => [].concat(e.target || []);

// Frameworks that build to plain files. Everything else is treated as an app with a server part.
const STATIC = new Set(['angular', 'brunch', 'create-react-app', 'docusaurus', 'docusaurus-2', 'dojo', 'eleventy', 'ember', 'gatsby', 'gridsome',
  'hexo', 'hugo', 'ionic-angular', 'ionic-react', 'jekyll', 'middleman', 'parcel', 'polymer', 'preact', 'saber', 'sanity', 'sanity-v2', 'scully',
  'stencil', 'storybook', 'svelte', 'umijs', 'vite', 'vitepress', 'vue', 'vuepress', 'zola']);
const RUN_HINT = {
  nextjs: ['npx next start', 'Next.js runs as a Node server: `next build` then `next start` (port 3000), or set `output: "standalone"` and run `node .next/standalone/server.js` in a small container.'],
  nuxtjs: ['node .output/server/index.mjs', 'Nuxt builds a Node server with the node-server preset: `node .output/server/index.mjs` (port 3000).'],
  remix: [null, 'Remix runs as a Node server, for example `remix-serve build/server/index.js`.'],
  sveltekit: [null, 'SvelteKit needs @sveltejs/adapter-node instead of the Vercel adapter, then `node build` (port 3000).'],
  'sveltekit-1': [null, 'SvelteKit needs @sveltejs/adapter-node instead of the Vercel adapter, then `node build` (port 3000).'],
  astro: [null, 'Astro is static unless it uses server rendering; with SSR, switch to @astrojs/node and run `node ./dist/server/entry.mjs`.'],
};

// Vercel Marketplace storage shows up as variables with a contentHint naming the store.
const STORE_KIND = (t) => (t.startsWith('postgres-') ? 'postgres' : t.startsWith('redis-') ? 'redis' : t.startsWith('blob-') ? 'blob' : null);
function storeRef(type, svc) {
  const S = (k) => `\${{${svc}.${k}}}`;
  if (['postgres-url', 'postgres-url-non-pooling', 'postgres-prisma-url', 'postgres-url-no-ssl'].includes(type))
    return `postgresql://${S('POSTGRES_USER')}:${S('POSTGRES_PASSWORD')}@${S('PRIVATE_HOST')}:5432/${S('POSTGRES_DB')}`;
  return { 'postgres-user': S('POSTGRES_USER'), 'postgres-password': S('POSTGRES_PASSWORD'), 'postgres-database': S('POSTGRES_DB'), 'postgres-host': S('PRIVATE_HOST'),
    'redis-url': `redis://default:${S('REDIS_PASSWORD')}@${S('PRIVATE_HOST')}:6379` }[type] || null;
}

function repoOf(link) {
  if (!link) return null;
  if (/^github/.test(link.type) && link.org && link.repo) return { type: 'github', repo: `${link.org}/${link.repo}` };
  if (link.type === 'gitlab') {
    const path = link.projectUrl ? new URL(link.projectUrl).pathname.replace(/^\/|\/$/g, '') : [link.projectNamespace, link.projectName].filter(Boolean).join('/');
    return path ? { type: 'gitlab', repo: path } : null;
  }
  if (link.type === 'bitbucket' && link.owner && link.slug) return { type: 'bitbucket', repo: `${link.owner}/${link.slug}` };
  return null;
}

export async function inventory(projectId, { environment, showValues = false } = {}) {
  if (!projectId) throw new Error('A project id or name is required (list them with the projects command)');
  const id = encodeURIComponent(projectId);
  const p = await get(`/v9/projects/${id}`);
  const notes = [];
  const [envBody, domains, custom, team] = await Promise.all([
    get(`/v10/projects/${id}/env`).catch((e) => { notes.push(`Environment variables not read: ${e.message}`); return { envs: [] }; }),
    all(`/v9/projects/${id}/domains`, 'domains').catch((e) => { notes.push(`Domains not read: ${e.message}`); return []; }),
    get(`/v9/projects/${id}/custom-environments`).then((b) => b.environments || []).catch(() => []),
    TEAM() ? get(`/v2/teams/${encodeURIComponent(TEAM())}`).catch(() => null) : null,
  ]);
  const envs = (Array.isArray(envBody) ? envBody : envBody.envs || []).filter((e) => e.type !== 'system');

  // Storage stores (Postgres, Redis/KV, Blob) from the variables they inject.
  const stores = new Map();
  for (const e of envs) {
    const h = e.contentHint;
    const kind = h?.type && STORE_KIND(h.type);
    if (!kind || stores.has(h.storeId)) continue;
    const taken = [...stores.values()].filter((s) => s.kind === kind).length;
    stores.set(h.storeId, { id: h.storeId, kind, name: taken ? `${kind}-${taken + 1}` : kind });
  }
  const integrations = [...new Set(envs.filter((e) => e.configurationId && !stores.has(e.contentHint?.storeId)).map((e) => e.configurationId))];
  if (integrations.length) notes.push(`Variables set by Marketplace integrations (${integrations.join(', ')}): check what each integration provides and how to replace it.`);

  const repo = repoOf(p.link);
  const fw = p.framework || null;
  const isStatic = (fw && STATIC.has(fw)) || (!fw && !!p.outputDirectory);
  const appName = p.name;
  const hint = RUN_HINT[fw] || [null, isStatic ? null : `${fw || 'This project'} runs its server code as Vercel Functions; on a new host it runs as a Node (or ${fw || 'language'}) server in a container.`];
  const prodDeploy = p.targets?.production || p.latestDeployments?.[0] || null;
  const region = p.serverlessFunctionRegion || (p.resourceConfig?.functionDefaultRegions || []).join(', ') || null;

  const envList = [
    ...['production', 'preview', 'development'].map((n) => ({ id: n, name: n, custom: false })),
    ...custom.map((c) => ({ id: c.id, name: c.slug, custom: true })),
  ].filter((e) => !environment || e.name === environment || e.id === environment);
  if (!envList.length) throw new Error(`No environment "${environment}" in ${p.name} (production, preview, development${custom.length ? ', ' + custom.map((c) => c.slug).join(', ') : ''})`);

  const appliesTo = (e, env) => (env.custom ? (e.customEnvironmentIds || []).includes(env.id) : targetsOf(e).includes(env.name));
  const shownValue = (e) => {
    if (e.type !== 'plain') return HIDDEN;
    return maskVars({ [e.key]: e.value ?? '' }, showValues)[e.key];
  };

  const result = {
    exportedAt: new Date().toISOString(),
    project: { id: p.id, name: p.name, description: null, workspace: team?.slug || team?.name || TEAM(), createdAt: iso(p.createdAt), updatedAt: iso(p.updatedAt) },
    valuesShown: showValues,
    notes,
    environments: [],
    // What terraform() needs beyond the common format. Values here are only those shown above.
    platformData: {
      teamId: TEAM(), framework: fw, repo, productionBranch: p.link?.productionBranch || null,
      buildCommand: p.buildCommand || null, installCommand: p.installCommand || null, outputDirectory: p.outputDirectory || null,
      devCommand: p.devCommand || null, ignoreCommand: p.commandForIgnoringBuildStep || null, rootDirectory: p.rootDirectory || null,
      nodeVersion: p.nodeVersion || null, serverlessFunctionRegion: p.serverlessFunctionRegion || null,
      crons: p.crons?.definitions?.length ? { enabled: !!p.crons.enabledAt && !p.crons.disabledAt, definitions: p.crons.definitions.map((c) => ({ path: c.path, schedule: c.schedule })) } : null,
      envVars: envs.map((e) => ({ id: e.id, key: e.key, type: e.type, target: targetsOf(e), gitBranch: e.gitBranch || null, customEnvironmentIds: e.customEnvironmentIds || [],
        managedBy: e.configurationId || (e.contentHint?.storeId ? 'storage' : null), comment: e.comment || null, value: e.type === 'plain' ? shownValue(e) : HIDDEN })),
      domains: domains.map((d) => ({ name: d.name, redirect: d.redirect || null, redirectStatusCode: d.redirectStatusCode || null, gitBranch: d.gitBranch || null, customEnvironmentId: d.customEnvironmentId || null, verified: d.verified })),
    },
  };
  if (p.passwordProtection) notes.push('Password protection is on; the password is not readable and is not exported.');
  if (fw === 'nextjs') notes.push('Next.js features that are Vercel services (Image Optimization, ISR cache, Middleware at the edge) need their self-hosted equivalents: see nextjs.org/docs/app/building-your-application/deploying#self-hosting.');

  for (const env of envList) {
    const vars = {};
    const svcNotes = [];
    for (const e of envs.filter((x) => appliesTo(x, env))) {
      if (e.gitBranch) { svcNotes.push(`\`${e.key}\` has its own value for branch \`${e.gitBranch}\`.`); continue; }
      const st = e.contentHint?.storeId && stores.get(e.contentHint.storeId);
      const r = st && storeRef(e.contentHint.type, st.name);
      vars[e.key] = r || shownValue(e);
    }
    const envDomains = domains.filter((d) => (env.custom ? d.customEnvironmentId === env.id : env.name === 'production' ? !d.gitBranch && !d.customEnvironmentId : env.name === 'preview' && !!d.gitBranch));
    const platformDomains = envDomains.filter((d) => /\.vercel\.app$/.test(d.name));
    const customDomains = envDomains.filter((d) => !/\.vercel\.app$/.test(d.name));
    for (const d of envDomains.filter((x) => x.redirect)) svcNotes.push(`${d.name} redirects to ${d.redirect} (${d.redirectStatusCode || 307}).`);
    for (const d of envDomains.filter((x) => x.gitBranch)) svcNotes.push(`${d.name} serves branch \`${d.gitBranch}\`.`);
    if (env.name === 'production' && fw && !isStatic) svcNotes.push('Server routes and API routes run as Vercel Functions here; on the new host they run inside this app\'s server.');
    if (hint[1] && env.name === 'production') svcNotes.unshift(hint[1]);
    if (p.rootDirectory) svcNotes.push(`Monorepo: the app lives in \`${p.rootDirectory}\`.`);
    if (env.name === 'production' && p.resourceConfig?.functionDefaultTimeout) svcNotes.push(`Function timeout ${p.resourceConfig.functionDefaultTimeout} s${p.resourceConfig.fluid ? ', Fluid compute on' : ''}.`);
    const port = isStatic ? null : 3000; // the usual port of a Node framework server; Vercel itself has none
    const services = [{
      id: p.id, name: appName,
      kind: isStatic ? 'static-site' : 'app-from-repo',
      managed: false, plan: null, suggestedImage: null,
      source: { repo: repo?.repo || null, branch: env.name === 'production' ? p.link?.productionBranch || null : null, image: null, rootDirectory: p.rootDirectory || null, dockerfilePath: null, configFile: 'vercel.json' },
      build: { builder: fw ? `vercel/${fw}` : 'vercel', buildCommand: p.buildCommand || null },
      run: { startCommand: isStatic ? null : hint[0], preDeployCommand: null, cronSchedule: null, replicas: 1, region, sleepWhenIdle: false, healthcheckPath: null, restart: null, restartMaxRetries: null },
      status: env.name === 'production' ? prodDeploy?.readyState || 'NEVER_DEPLOYED' : 'n/a',
      lastDeployAt: env.name === 'production' ? iso(prodDeploy?.createdAt) : null,
      domains: { platform: platformDomains.map((d) => ({ domain: d.name, port })), custom: customDomains.map((d) => ({ domain: d.name, port })), tcp: [] },
      volumes: [],
      variables: vars,
      notes: [...new Set(svcNotes)],
      fromTemplate: false,
    }];
    if (isStatic) services[0].notes.push(`Output directory: \`${p.outputDirectory || 'framework default'}\`.`);
    // Stores used by this environment.
    const used = new Set(envs.filter((x) => appliesTo(x, env) && x.contentHint?.storeId).map((x) => x.contentHint.storeId));
    const buckets = [];
    for (const st of stores.values()) {
      if (!used.has(st.id)) continue;
      if (st.kind === 'blob') { buckets.push({ name: st.name, objects: null, sizeMB: null, note: `Vercel Blob store ${st.id}; size not read. Copy with the @vercel/blob list API or rclone over HTTP.` }); continue; }
      const pg = st.kind === 'postgres';
      services.push({
        id: st.id, name: st.name, kind: st.kind, managed: true, plan: null,
        suggestedImage: dbImage(st.kind, null),
        source: { repo: null, branch: null, image: null, rootDirectory: null, dockerfilePath: null, configFile: null },
        build: { builder: null, buildCommand: null },
        run: { startCommand: null, preDeployCommand: null, cronSchedule: null, replicas: 1, region: null, sleepWhenIdle: false, healthcheckPath: null, restart: null, restartMaxRetries: null },
        status: 'MANAGED', lastDeployAt: null,
        domains: { platform: [], custom: [], tcp: [] },
        volumes: [],
        variables: pg ? { POSTGRES_USER: HIDDEN, POSTGRES_PASSWORD: HIDDEN, POSTGRES_DB: HIDDEN } : { REDIS_PASSWORD: HIDDEN },
        notes: [pg
          ? `Vercel Marketplace Postgres store ${st.id} (usually Neon). The version is not shown by the Vercel API: check it with \`SELECT version()\` and pin the image to the same major.`
          : `Vercel Marketplace Redis/KV store ${st.id} (usually Upstash). Variables for its REST API (KV_REST_API_URL/TOKEN) need a REST proxy for a self-hosted Redis, or a switch to a redis:// client.`],
        fromTemplate: false,
      });
    }
    // Vercel Cron Jobs call a path of the app on a schedule (production only).
    if (env.name === 'production' && result.platformData.crons) {
      const auth = 'CRON_SECRET' in vars;
      for (const c of result.platformData.crons.definitions) {
        services.push({
          id: `${p.id}:cron:${c.path}`, name: `cron-${slug(c.path)}`, kind: 'cron', managed: false, plan: null, suggestedImage: null,
          source: { repo: null, branch: null, image: 'curlimages/curl', rootDirectory: null, dockerfilePath: null, configFile: 'vercel.json' },
          build: { builder: null, buildCommand: null },
          run: { startCommand: `curl -fsS ${auth ? '-H "Authorization: Bearer ${CRON_SECRET}" ' : ''}http://${slug(appName)}:3000${c.path}`, preDeployCommand: null, cronSchedule: c.schedule, replicas: 1, region: null, sleepWhenIdle: false, healthcheckPath: null, restart: null, restartMaxRetries: null },
          status: result.platformData.crons.enabled ? 'ENABLED' : 'DISABLED', lastDeployAt: null,
          domains: { platform: [], custom: [], tcp: [] }, volumes: [],
          variables: {},
          notes: [`Vercel Cron Job: GET ${c.path} on the production deployment. Defined in vercel.json in the repo.${auth ? ' Vercel sends CRON_SECRET as a Bearer token; the command does the same.' : ''}`],
          fromTemplate: false,
        });
      }
    }
    result.environments.push({ id: env.id, name: env.name, sharedVariables: {}, buckets, services });
  }
  return result;
}

// ---------------------------------------------------------------- Terraform
// vercel/vercel provider. One vercel_project, one vercel_project_environment_variable per Vercel
// variable (it carries its own targets), one vercel_project_domain per domain, vercel_project_crons.
export function terraform(inv) {
  const R = [];
  const notes = [];
  const p = inv.project;
  const d = inv.platformData || {};
  const team = d.teamId;
  const imp = (...parts) => [team, ...parts].filter(Boolean).join('/');
  const projectRef = ref(`vercel_project.${tfName(p.name)}.id`);
  R.push({
    type: 'vercel_project', name: p.name, importId: imp(p.id),
    comment: `Team: ${p.workspace || 'personal account'}`,
    body: {
      name: p.name,
      framework: d.framework || undefined,
      git_repository: d.repo ? { type: d.repo.type, repo: d.repo.repo, production_branch: d.productionBranch || undefined } : undefined,
      root_directory: d.rootDirectory || undefined,
      build_command: d.buildCommand || undefined,
      install_command: d.installCommand || undefined,
      output_directory: d.outputDirectory || undefined,
      dev_command: d.devCommand || undefined,
      ignore_command: d.ignoreCommand || undefined,
      node_version: d.nodeVersion || undefined,
      serverless_function_region: d.serverlessFunctionRegion || undefined,
    },
  });
  if (!d.repo) notes.push('The project is not linked to a Git repository the provider supports (GitHub, GitLab, Bitbucket); deployments come from the CLI or another source.');
  const used = new Set();
  const uniq = (n) => { let x = tfName(n); while (used.has(x)) x += '_2'; used.add(x); return x; };
  const managed = [];
  let unreadable = 0;
  for (const e of d.envVars || []) {
    if (e.managedBy) { managed.push(e.key); continue; }
    const scope = e.customEnvironmentIds.length ? 'custom' : e.target.join('_') || 'none';
    const name = uniq(`${e.key}_${scope}${e.gitBranch ? '_' + e.gitBranch : ''}`);
    const hidden = e.value === HIDDEN;
    if (e.type !== 'plain') unreadable++;
    const value = hidden || !plainSafe(e.key, e.value) ? secret(name, hidden ? '' : e.value) : e.value;
    R.push({
      type: 'vercel_project_environment_variable', name, importId: imp(p.id, e.id),
      comment: e.type !== 'plain' ? `${e.type} variable: the API does not return its value; fill it in terraform.tfvars.` : undefined,
      body: {
        project_id: projectRef,
        key: e.key,
        value,
        target: e.target.length ? e.target : undefined,
        custom_environment_ids: e.customEnvironmentIds.length ? e.customEnvironmentIds : undefined,
        git_branch: e.gitBranch || undefined,
        sensitive: e.type === 'sensitive',
        comment: e.comment || undefined,
      },
    });
  }
  if (managed.length) notes.push(`Variables managed by storage or Marketplace integrations are left out (${[...new Set(managed)].join(', ')}): Vercel sets them when the store is connected.`);
  if (unreadable) notes.push(`${unreadable} encrypted or sensitive variable${unreadable === 1 ? '' : 's'}: Vercel does not return the value, so terraform.tfvars needs it from you. Until then terraform plan shows a change for them.`);
  for (const dm of d.domains || []) {
    R.push({
      type: 'vercel_project_domain', name: `domain_${dm.name}`, importId: imp(p.id, dm.name),
      comment: /\.vercel\.app$/.test(dm.name) ? 'Vercel subdomain' : 'DNS stays wherever it is hosted today.',
      body: {
        project_id: projectRef, domain: dm.name,
        redirect: dm.redirect || undefined, redirect_status_code: dm.redirect ? dm.redirectStatusCode || 307 : undefined,
        git_branch: dm.gitBranch || undefined, custom_environment_id: dm.customEnvironmentId || undefined,
      },
    });
  }
  if (d.crons) {
    R.push({ type: 'vercel_project_crons', name: `${p.name}_crons`, importId: imp(p.id), body: { project_id: projectRef, enabled: d.crons.enabled } });
    notes.push(`Cron schedules (${d.crons.definitions.map((c) => `${c.path} ${c.schedule}`).join(', ')}) live in vercel.json in the repo; Terraform only turns crons on or off.`);
  }
  const stores = inv.environments.flatMap((e) => [...e.services.filter((s) => s.managed), ...e.buckets]).map((s) => s.name);
  if (stores.length) notes.push(`Storage (${[...new Set(stores)].join(', ')}) is provisioned through the Vercel Marketplace and is not exported as Terraform.`);
  notes.push('Deployment protection, firewall, analytics and other team settings are not exported.');
  return {
    provider: { name: 'vercel', source: 'vercel/vercel', version: '~> 5.0', tokenEnv: 'VERCEL_API_TOKEN', config: team ? { team } : {} },
    resources: R,
    notes: [...new Set(notes)],
  };
}

export default {
  platform: 'vercel', title: 'Vercel', tool: 'vercel-export', version: VERSION, composeEnvironments: ['production'],
  auth: 'VERCEL_TOKEN (vercel.com/account/tokens) or `vercel login`; VERCEL_TEAM_ID for a team.',
  listProjects, inventory, terraform,
};
