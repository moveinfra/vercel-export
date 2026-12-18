# vercel-export

[![test](https://github.com/moveinfra/vercel-export/actions/workflows/test.yml/badge.svg)](https://github.com/moveinfra/vercel-export/actions/workflows/test.yml)

Status: built from the API documentation and tested against a fake API; not yet run against a real Vercel account.

Read a [Vercel](https://vercel.com) project and write down what is in it, in a form a person can read and another host can use:

- `inventory.md`: the app (framework, Git repository and production branch, root directory, build and install commands, Node version, function region), storage connected from the Vercel Marketplace (Postgres, Redis/KV, Blob), cron jobs, domains (Vercel subdomains, custom domains that need a DNS change, redirects, branch domains) and variable names per environment (production, preview, development, plus custom environments)
- `inventory.json`: the same data, for scripts
- `docker-compose.yml` and `.env.example` per environment: a draft that runs the project somewhere else. Storage variables become references to a Postgres or Redis container (`POSTGRES_URL` turns into `postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}`), and each cron job becomes a `curl` container that calls the same path
- `terraform/`: the project as Terraform for the [Vercel provider](https://registry.terraform.io/providers/vercel/vercel/latest), with `import` blocks, so `terraform plan` shows whether the export matches what runs. Secrets become sensitive variables

It also runs as an MCP server, so Claude or another agent can read a Vercel project and plan the move with you.

**Read-only.** It only sends GET requests. Nothing on Vercel is created, changed, redeployed or deleted.

**Secrets stay hidden by default.** Only variables of type `plain` can show a value at all, and only when the value has a shape no credential has (a port number, `true`, `production`, a file path) and the name doesn't sound secret. Encrypted, sensitive and secret variables are always `••••`, with or without `--show-values`: the tool never asks Vercel to decrypt them. Use `--show-values` in the CLI to put the plain values into the files. The MCP server has no such option, so hidden values never reach the agent.

Built by [MoveInfra](https://moveinfra.eu), where we move companies off US clouds to EU ones. Not affiliated with Vercel.

One of a family of exporters with the same output format ([moveinfra.inventory/v1](https://github.com/moveinfra/paas-export-core/blob/main/FORMAT.md)): Railway, Heroku, Render, Fly.io, DigitalOcean App Platform, Supabase, Vercel, Netlify. See [paas-export-core](https://github.com/moveinfra/paas-export-core).

## Use

Node 20 or newer.

```sh
export VERCEL_TOKEN=...                    # vercel.com/account/tokens
export VERCEL_TEAM_ID=team_...             # only for projects that belong to a team
npx vercel-export projects                 # ids and names
npx vercel-export export <project>         # id or name; writes ./vercel-export-<name>/
npx vercel-export show <project>           # inventory to stdout (--json for JSON)
```

Options: `--env production` for one environment (default: production, preview, development and any custom environments), `--out <dir>`, `--show-values`.

Token lookup, first found wins: `VERCEL_TOKEN`, then the Vercel CLI's `auth.json` after `vercel login` (`~/Library/Application Support/com.vercel.cli/auth.json` on macOS, `~/.local/share/com.vercel.cli/auth.json` on Linux). The team comes from `VERCEL_TEAM_ID` or `VERCEL_ORG_ID` and is sent as `teamId` on every request.

## MCP server

```sh
claude mcp add -s user vercel-export -e VERCEL_TOKEN=... -e VERCEL_TEAM_ID=... -- npx -y vercel-export mcp
```

Claude Desktop, Cursor and other clients:

```json
{
  "mcpServers": {
    "vercel-export": {
      "command": "npx",
      "args": ["-y", "vercel-export", "mcp"],
      "env": { "VERCEL_TOKEN": "...", "VERCEL_TEAM_ID": "team_..." }
    }
  }
}
```

| Tool | What it does |
|---|---|
| `vercel_projects` | Projects the token can see |
| `vercel_inventory` | One project as Markdown or JSON |
| `vercel_compose` | docker-compose draft and `.env.example` for one environment |
| `vercel_terraform` | The project as Terraform with import blocks |

## How a Vercel project is described

- One service per project. Frameworks that build to plain files (Vite, Create React App, Gatsby, Hugo, Docusaurus...) are a static site. Everything else, Next.js included, is an app built from the repo: on another host it runs as a Node server in a container (`next start`, or `node .next/standalone/server.js` with `output: "standalone"`). The API routes and server functions Vercel runs as Functions run inside that server.
- Marketplace storage is found through the variables it injects (`contentHint` in the API): Postgres and Redis/KV stores become managed database services, Blob stores become buckets. The store's version and size are not in the API.
- Cron jobs come from the project's cron definitions (written in `vercel.json` in the repo). Each one becomes a cron service that calls the path on the app, with `CRON_SECRET` as a Bearer token if the project has one.
- Variables with a value for one Git branch only are listed as notes and exported to Terraform with `git_branch`.

## What the Terraform covers

| Resource | Import ID |
|---|---|
| `vercel_project` (framework, Git repository, root directory, build, install, output and dev commands, Node version, function region) | `[team_id/]project_id` |
| `vercel_project_environment_variable`, one per Vercel variable with its targets, branch and `sensitive` flag | `[team_id/]project_id/env_id` |
| `vercel_project_domain`, with redirects and branch | `[team_id/]project_id/domain` |
| `vercel_project_crons` (on or off) | `[team_id/]project_id` |

Not covered, listed in `terraform/NOTES.md`: values of encrypted and sensitive variables (the API does not return them; put them into `terraform.tfvars`, until then `terraform plan` shows a change), variables managed by Marketplace integrations, the stores themselves, cron schedules (they live in `vercel.json`), deployment protection, firewall and other team settings.

## Tests

```sh
npm test
```

Runs the CLI and MCP server against a fake Vercel API with a sample project (Next.js app with custom domains and a redirect, Marketplace Postgres and Redis, a Blob store, a cron job, plain, encrypted and sensitive variables), fails if a secret from the sample shows up in any output, checks that encrypted values never appear even with `--show-values`, and runs `terraform validate` on the generated Terraform when Terraform is installed.

## Releasing

Bump the version in `package.json` and `server.json` (twice), then push a tag `vX.Y.Z`. The release workflow checks the versions match, runs the tests and publishes to npm (trusted publishing, no token) and the MCP registry.

## License

Apache-2.0
