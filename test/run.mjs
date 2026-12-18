// End-to-end: CLI against the fake API. Asserts secrets never leak without --show-values,
// and encrypted values (ciphertext from the API) never appear at all.
import { start } from './fake-api.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const srv = await start();
const env = { ...process.env, VERCEL_API_URL: `http://127.0.0.1:${srv.address().port}`, VERCEL_TOKEN: 'test-token', VERCEL_TEAM_ID: 'team_acme000000000000000001', HOME: '/nonexistent' };
delete env.VERCEL_ORG_ID;
const run = async (...a) => (await promisify(execFile)('node', ['cli.mjs', ...a], { env, encoding: 'utf8' })).stdout;
const out = new URL('./out/', import.meta.url).pathname;
const readAll = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.parentPath.includes('.terraform') && !f.name.startsWith('.terraform'))
  .map((f) => [join(f.parentPath, f.name), readFileSync(join(f.parentPath, f.name), 'utf8')]);
rmSync(out, { recursive: true, force: true });
try {
  const projects = await run('projects');
  assert.match(projects, /prj_shopweb0000000000000000001\s+shop-web\s+\(team_acme/);
  assert.match(projects, /prj_docs0000000000000000000002\s+docs/, 'second page of projects');
  await run('export', 'shop-web', '--out', out);
  const md = readFileSync(out + 'inventory.md', 'utf8');
  const compose = readFileSync(out + 'docker-compose.production.yml', 'utf8');
  const CIPHER = /FAKE0ciphertext|FAKE0pg0|FAKE0kv0|FAKE0blob0/;
  for (const [f, c] of readAll(out)) {
    assert.ok(!c.includes('FAKE0secret0value0for0tests'), `secret leaked into ${f}`);
    assert.ok(!c.includes('hunter2'), `short password under a plain name leaked into ${f}`);
    assert.ok(!CIPHER.test(c), `encrypted value leaked into ${f}`);
  }
  assert.match(md, /Workspace: acme/);
  assert.match(md, /\| shop-web \| App built from Git \| acme\/shop-web\/apps\/web \| READY \|/);
  assert.match(md, /PostgreSQL database \(managed by Vercel\)/);
  assert.match(md, /Redis \(managed by Vercel\)/);
  assert.match(md, /`LOG_LEVEL` \| `info`/);
  assert.match(md, /`FEATURE_REVIEWS` \| `true`/);
  assert.match(md, /DNS to change: www\.acme\.shop, acme\.shop/);
  assert.match(md, /acme\.shop redirects to www\.acme\.shop \(308\)/);
  assert.match(md, /Schedule: `0 7 \* \* \*`/);
  assert.match(md, /Vercel Blob store store_blob1/);
  assert.match(md, /next start/);
  assert.ok(!md.includes('VERCEL_URL'), 'system variables are skipped');
  assert.match(compose, /image: postgres\n/);
  assert.match(compose, /image: redis\n/);
  assert.match(compose, /POSTGRES_URL: postgresql:\/\/\$\{POSTGRES_USER\}:\$\{POSTGRES_PASSWORD\}@postgres:5432\/\$\{POSTGRES_DB\}/);
  assert.match(compose, /KV_URL: redis:\/\/default:\$\{REDIS_PASSWORD\}@redis:6379/);
  assert.match(compose, /image: curlimages\/curl/);
  assert.match(compose, /http:\/\/shop-web:3000\/api\/cron\/digest/);
  assert.match(compose, /"3000:3000"|3000:3000/);
  const dotenv = readFileSync(out + '.env.example.production', 'utf8');
  for (const k of ['STRIPE_SECRET_KEY', 'SESSION_SECRET', 'POSTGRES_PASSWORD', 'CRON_SECRET']) assert.match(dotenv, new RegExp('^' + k + '=$', 'm'));
  const preview = readFileSync(out + 'inventory.json', 'utf8');
  assert.match(preview, /"name": "preview"/);
  assert.match(md, /`NEXT_PUBLIC_API_BASE` has its own value for branch `staging`/);

  // --show-values: plain values appear, encrypted ones still never do
  await run('export', 'shop-web', '--out', out + 'withvalues', '--show-values');
  const jv = readFileSync(out + 'withvalues/inventory.json', 'utf8');
  assert.ok(jv.includes('FAKE0secret0value0for0tests') && jv.includes('hunter2'), '--show-values should include plain values');
  assert.ok(readFileSync(out + 'withvalues/terraform/terraform.tfvars', 'utf8').includes('FAKE0secret0value0for0tests'));
  for (const [f, c] of readAll(out + 'withvalues')) assert.ok(!CIPHER.test(c), `encrypted value leaked into ${f} with --show-values`);

  // Terraform
  const tfDir = out + 'terraform/';
  const tf = ['versions.tf', 'main.tf', 'imports.tf', 'variables.tf'].map((f) => readFileSync(tfDir + f, 'utf8')).join('\n');
  assert.match(tf, /resource "vercel_project" "shop_web"/);
  assert.match(tf, /framework\s+= "nextjs"/);
  assert.match(tf, /repo\s+= "acme\/shop-web"/);
  assert.match(tf, /production_branch = "main"/);
  assert.match(tf, /root_directory\s+= "apps\/web"/);
  assert.match(tf, /serverless_function_region = "fra1"/);
  assert.match(tf, /team = "team_acme000000000000000001"/);
  assert.match(tf, /resource "vercel_project_environment_variable" "log_level_production"/);
  assert.match(tf, /value\s+= "info"/);
  assert.match(tf, /value\s+= var\.stripe_secret_key_production/);
  assert.match(tf, /value\s+= var\.admin_production/);
  assert.match(tf, /sensitive\s+= true/);
  assert.match(tf, /git_branch = "staging"/);
  assert.ok(!/key\s+= "POSTGRES_URL"/.test(tf), 'integration-managed variables stay out of Terraform');
  assert.match(tf, /resource "vercel_project_domain" "domain_acme_shop"/);
  assert.match(tf, /redirect_status_code = 308/);
  assert.match(tf, /resource "vercel_project_crons"/);
  assert.match(tf, /id = "team_acme000000000000000001\/prj_shopweb0000000000000000001"\n/);
  assert.match(tf, /id = "team_acme000000000000000001\/prj_shopweb0000000000000000001\/env06"/);
  assert.match(tf, /id = "team_acme000000000000000001\/prj_shopweb0000000000000000001\/www\.acme\.shop"/);
  assert.match(readFileSync(tfDir + 'NOTES.md', 'utf8'), /Marketplace/);
  let tfBin = true;
  try { await promisify(execFile)('terraform', ['version']); } catch { tfBin = false; }
  if (tfBin && !process.env.SKIP_TF_VALIDATE) {
    await promisify(execFile)('terraform', ['init', '-backend=false', '-input=false'], { cwd: tfDir });
    const v = await promisify(execFile)('terraform', ['validate', '-json'], { cwd: tfDir });
    assert.equal(JSON.parse(v.stdout).valid, true, v.stdout);
    console.log('terraform validate: ok');
  } else console.log('terraform validate: skipped (terraform not installed)');

  // A static site without a team: import ids without the team prefix
  const { VERCEL_TEAM_ID, ...noTeam } = env;
  const docs = (await promisify(execFile)('node', ['cli.mjs', 'export', 'prj_docs0000000000000000000002', '--out', out + 'docs'], { env: noTeam, encoding: 'utf8' })).stdout;
  assert.match(docs, /Wrote/);
  const dmd = readFileSync(out + 'docs/inventory.md', 'utf8');
  assert.match(dmd, /\| docs \| Static site \| acme\/docs \|/);
  const dtf = readFileSync(out + 'docs/terraform/main.tf', 'utf8') + readFileSync(out + 'docs/terraform/imports.tf', 'utf8');
  assert.match(dtf, /type\s+= "gitlab"/);
  assert.match(dtf, /id = "prj_docs0000000000000000000002"/);
  console.log('all checks passed');
} finally {
  srv.close();
}
