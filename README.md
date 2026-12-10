# Takos Office

Self-hostable productivity suite — Docs, Slides, and Sheets — shipped in a single Worker with one unified `/mcp` endpoint. All files are persisted to an external `storage.object` backend (`takos-storage` or compatible API).

Repository: <https://github.com/takos-inc/takos-office>

## Launch Options

| Target | Path | Notes |
| --- | --- | --- |
| Local development | `bun run dev` (`bun run start`) | Runs `app/server.ts` locally on Bun (`http://127.0.0.1:8787`) |
| Docker Compose | [`deploy/docker/`](deploy/docker/) | Multi-stage image building and serving the unified Worker (`dist/worker.js`) with all three SPAs |
| Cloudflare Direct (Wrangler) | [`wrangler.toml`](wrangler.toml) | Direct Cloudflare Worker deploy via `wrangler` |
| Cloudflare Direct (OpenTofu) | [`deploy/cloudflare/`](deploy/cloudflare/) or root [`main.tf`](main.tf) | `cloudflare/cloudflare` `5.19.1` Worker + workers.dev or Custom Domain |
| Takoform Edge v1 | [`deploy/takoform-edge-v1/`](deploy/takoform-edge-v1/) | `takos-inc/edge` `~> 1.0` (`1.0.1`) on Takoserver or any Edge Forms `1.0.0` Host |
| Takosumi Capsule | [`deploy/takoform-v1/`](deploy/takoform-v1/) / [`deploy/takoform/`](deploy/takoform/) | Portable modules referenced by [`.well-known/takosumi.json`](.well-known/takosumi.json) |

### 1. Local Development

```bash
bun install
cp .env.example .env
# Point OBJECT_STORAGE_API_URL at a running object-storage service (e.g. takos-storage)
bun run dev
```

To build the unified Worker bundle (Docs + Slides + Sheets SPAs embedded in `dist/worker.js`):

```bash
bun run build
```

### 2. Docker Compose Self-Host

```bash
cp deploy/docker/.env.example deploy/docker/.env
# Edit deploy/docker/.env with storage, OIDC, and MCP credentials
docker compose -f deploy/docker/compose.yml up -d --build
```

The container builds `dist/worker.js` and serves `/`, `/docs`, `/slide`, `/sheet`, `/api/*`, `/mcp`, and `/healthz` via `scripts/serve-worker.ts`.

### 3. Cloudflare Direct

**With Wrangler:**

```bash
bun run build
wrangler secret put APP_SESSION_SECRET
wrangler secret put OBJECT_STORAGE_ACCESS_TOKEN
wrangler secret put MCP_AUTH_TOKEN
wrangler deploy
```

**With OpenTofu (`deploy/cloudflare/`):**

```bash
bun run build
export CLOUDFLARE_API_TOKEN="<token>"
tofu -chdir=deploy/cloudflare init
tofu -chdir=deploy/cloudflare apply \
  -var cloudflare_account_id="<32-hex-account-id>" \
  -var cloudflare_workers_subdomain="<workers-dev-subdomain>" \
  -var project_name="takos-office" \
  -var app_url="https://takos-office.<workers-dev-subdomain>.workers.dev" \
  -var object_storage_api_url="https://storage.example.com/o" \
  -var object_storage_access_token="<storage-token>" \
  -var object_storage_workspace_id="<workspace-id>" \
  -var app_capsule_id="<capsule-id>" \
  -var takosumi_accounts_issuer_url="https://accounts.example.com" \
  -var takosumi_accounts_client_id="<oidc-client-id>"
```

See [`deploy/cloudflare/README.md`](deploy/cloudflare/README.md) for custom-domain and runtime-storage options. Root [`main.tf`](main.tf) remains available for Takosumi-managed Cloudflare installs and pinned release artifacts.

### 4. Takoform Edge v1 (Takoserver)

Deploy on any Takoform v1 Host implementing Edge Forms `1.0.0` with [`deploy/takoform-edge-v1/`](deploy/takoform-edge-v1/):

```bash
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<host-bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"
export TF_VAR_worker_manifest_url="https://artifacts.example.com/takos-office/v0.3.1/worker-manifest.json"
export TF_VAR_worker_manifest_sha256="<64-hex-sha256>"
export TF_VAR_app_capsule_id="<capsule-id>"
export TF_VAR_object_storage_workspace_id="<workspace-id>"
export TF_VAR_takosumi_control_api_url="https://api.takosumi.com"
export TF_VAR_takosumi_accounts_issuer_url="https://accounts.example.com"
export TF_VAR_takosumi_accounts_client_id="<oidc-client-id>"

tofu -chdir=deploy/takoform-edge-v1 init
tofu -chdir=deploy/takoform-edge-v1 apply
```

See [`deploy/takoform-edge-v1/README.md`](deploy/takoform-edge-v1/README.md) for artifact manifest formatting and secret rotation details.

## HTTP and MCP Surfaces

| URL | Surface |
| --- | --- |
| `/` | Suite shell (navigation, recent files, cross-editor search) |
| `/docs` | Document editor (`.docx` import/export) |
| `/slide` | Presentation editor (`.pptx` import/export, PNG/PDF export) |
| `/sheet` | Spreadsheet editor (`.xlsx` import/export, HyperFormula engine) |
| `/api/office/{items,search}` | Cross-editor recent items and search API |
| `/mcp` | Unified Streamable HTTP MCP server (`docs_*`, `slide_*`, `sheet_*` tools) |
| `/health`, `/healthz` | Readiness probe |

## Storage and Authorization

- **Storage modes**:
  - **Standalone**: Configure `OBJECT_STORAGE_API_URL`, `OBJECT_STORAGE_ACCESS_TOKEN`, optional `OBJECT_STORAGE_KEY_PREFIX`, and `TAKOS_SPACE_ID`.
  - **Takosumi runtime authorization**: Configure explicit `TAKOSUMI_CONTROL_API_URL`, OIDC sign-in, `APP_CAPSULE_ID`, and `APP_WORKSPACE_ID` / `TAKOS_SPACE_ID`. Each browser storage operation requests a short-lived `storage.object.*` token with `dataScope: "app-shared.v1"`. In this mode `/healthz` validates configuration only (`storageProbed: false`).
- **Browser sign-in**: Authenticated by default (fail-closed `503` when misconfigured). Requires `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, and `APP_SESSION_SECRET` unless `ALLOW_UNAUTHENTICATED_ACCESS=1` is explicitly set. Every data request revalidates the signed-in principal against OIDC UserInfo and enforces same-origin CSRF checks on mutations.
- **MCP authentication**: Accepts short-lived `mcp.invoke` Interface OAuth bearer tokens (validated via OIDC UserInfo against `APP_URL/mcp`, `APP_CAPSULE_ID`, and optional `APP_WORKSPACE_ID`), or an explicit `MCP_AUTH_TOKEN` for standalone deployments. Unauthenticated MCP requires `MCP_ALLOW_UNAUTHENTICATED=1`.

## File Compatibility and Limits

The lossless editing state is stored as private JSON records under `/takos-docs/`, `/takos-slide/`, and `/takos-excel/` in object storage with `If-Match` / `If-None-Match` optimistic concurrency.

| Editor | Exchange format | Preserved content |
| --- | --- | --- |
| Docs | `.docx` | Paragraphs, headings, lists, tables, links, inline styles, embedded raster images |
| Slides | `.pptx` | Slide order/dimensions, text, basic shapes, raster images, backgrounds, speaker notes |
| Sheets | `.xlsx` | Worksheets, typed values, formulas with cached results, common formatting, row/column sizes |

Import bounds: 25 MiB compressed, 100 MiB expanded, 10,000 ZIP entries, 7 MiB converted JSON state, 5 MiB / 32M pixels embedded raster images per deck, and up to 1,000 rows / 100 columns / 10,000 populated cells for Sheets. Encrypted archives, macros, embedded executables, XML entity declarations, and external resource fetches are rejected.

## Repository Layout

```text
takos-office/
  app/
    docs/          Docs editor SPA + Hono API routes (/docs)
    slide/         Slides editor SPA + Hono API routes (/slide)
    sheet/         Sheets editor SPA + Hono API routes (/sheet)
    shared/        Shared auth, Interface OAuth, MCP factory, and object-storage client
    server.ts      Unified Hono server
    mcp.ts         Unified MCP server
    build-worker.ts Bundles all three SPAs + Worker into dist/worker.js
  deploy/
    takoform-edge-v1/  Takoform Edge v1 (takos-inc/edge 1.0.1) module
    cloudflare/        Direct Cloudflare OpenTofu module
    docker/            Docker + Compose self-host setup
    takoform-v1/       Takosumi Host source-built module
    takoform/          Legacy Takoform module
  docs/            Interface specs and roadmap
  site/            Static marketing site (office.takos.jp)
```

## Development Checks

```bash
bun run check
tofu -chdir=deploy/takoform-edge-v1 validate && tofu -chdir=deploy/takoform-edge-v1 test
tofu -chdir=deploy/cloudflare validate && tofu -chdir=deploy/cloudflare test
docker compose -f deploy/docker/compose.yml config
```
