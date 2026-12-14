# Takos Office

Self-hostable productivity suite — Docs, Slides, and Sheets — shipped in a single Worker with one unified `/mcp` server. On Takoform Edge v1 it provisions an embedded `ObjectBucket` (`BUCKET`) by default for zero-dependency 1-tap installs, or connects to an external `storage.object` backend (`takos-storage` or Takosumi runtime authorization).

Repository: <https://github.com/takos-inc/takos-office>

## Launch Options

| Target | Path | Notes |
| --- | --- | --- |
| Takosumi v2.6 / Takoform Edge v1 | [`deploy/takoform-edge-v1/`](deploy/takoform-edge-v1/README.md) | 1-tap install (`takos-inc/edge` `1.0.1`), embedded `ObjectBucket`, pinned `v0.3.2` WorkerBundle manifest |
| Local development | `bun run dev` (`bun run start`) | Runs `app/server.ts` locally on Bun (`http://127.0.0.1:8787`) |
| Docker Compose | [`deploy/docker/`](deploy/docker/) | Multi-stage image building and serving the unified Worker (`dist/worker.js`) with all three SPAs |
| Cloudflare Direct (OpenTofu) | [`deploy/cloudflare/`](deploy/cloudflare/README.md) or root [`main.tf`](main.tf) | `cloudflare/cloudflare` `5.19.1` Worker + workers.dev or Custom Domain |
| Cloudflare Direct (Wrangler) | [`wrangler.toml`](wrangler.toml) | Direct Cloudflare Worker deploy via `wrangler` |
| Legacy Takoform modules | [`deploy/takoform-v1/`](deploy/takoform-v1/) / [`deploy/takoform/`](deploy/takoform/README.md) | Retained modules referenced by [`.well-known/takosumi.json`](.well-known/takosumi.json) |

### 1. Takosumi v2.6 1-Tap Install / Takoform Edge v1 (Recommended)

Install directly into Takosumi using the canonical repository URL and Edge v1 module path (matching [`.well-known/tcs.json`](.well-known/tcs.json)):

```text
https://app.takosumi.com/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos-office.git&path=deploy%2Ftakoform-edge-v1
```

`deploy/takoform-edge-v1/variables.tf` pins the immutable `v0.3.2` `WorkerBundle/1.0.0` manifest by commit SHA and SHA-256 digest, and provisions an embedded `edge_object_bucket` (`BUCKET`) automatically when external storage variables are omitted.

For CLI deployment on Takoserver or any Takoform v1 Host implementing Edge Forms `1.0.0`:

```bash
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<host-bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"
export TF_VAR_takosumi_accounts_issuer_url="https://accounts.example.com"
export TF_VAR_takosumi_accounts_client_id="<oidc-client-id>"
# Optional: pass explicit app_session_secret and mcp_auth_token for zero-secret OpenTofu state
export TF_VAR_app_session_secret="$(openssl rand -hex 32)"
export TF_VAR_mcp_auth_token="$(openssl rand -hex 32)"

tofu -chdir=deploy/takoform-edge-v1 init
tofu -chdir=deploy/takoform-edge-v1 apply
```

See [`deploy/takoform-edge-v1/README.md`](deploy/takoform-edge-v1/README.md) for custom manifest overrides, external `storage.object` wiring, and write-only secret rotation.

### 2. Local Development

```bash
bun install --frozen-lockfile
cp .env.example .env
# Point OBJECT_STORAGE_API_URL at a running object-storage service (e.g. takos-storage)
bun run dev
```

To build the unified Worker bundle (Docs + Slides + Sheets SPAs embedded in `dist/worker.js`):

```bash
bun run build
```

### 3. Docker Compose Self-Host

```bash
cp deploy/docker/.env.example deploy/docker/.env
# Edit deploy/docker/.env with storage, OIDC, and MCP credentials
docker compose -f deploy/docker/compose.yml up -d --build
```

The container builds `dist/worker.js` and serves `/`, `/docs`, `/slide`, `/sheet`, `/api/*`, `/mcp`, and `/healthz` via `scripts/serve-worker.ts`.

### 4. Cloudflare Direct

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

**With Wrangler:**

```bash
bun run build
wrangler secret put APP_SESSION_SECRET
wrangler secret put OBJECT_STORAGE_ACCESS_TOKEN
wrangler secret put MCP_AUTH_TOKEN
wrangler deploy
```

See [`deploy/cloudflare/README.md`](deploy/cloudflare/README.md) for custom-domain and runtime-storage options. Root [`main.tf`](main.tf) remains available for Takosumi-managed Cloudflare installs and pinned release artifacts: selecting the Cloudflare option in Takosumi includes the Office Worker in the plan by default (review the plan before applying), while standalone OpenTofu usage requires setting both `enable_cloudflare_resources` and `enable_cloudflare_worker_script` to `true`.

## HTTP and MCP Surfaces

| URL | Surface |
| --- | --- |
| `/` | Suite shell (navigation, recent files, cross-editor search) |
| `/docs` | Document editor (`.docx` import/export) |
| `/slide` | Presentation editor (`.pptx` import/export, PNG/PDF export) |
| `/sheet` | Spreadsheet editor (`.xlsx` import/export, HyperFormula engine) |
| `/api/office/{items,search}` | Cross-editor recent items and search API |
| `/mcp` | Unified Streamable HTTP MCP server (`docs_*`, `slide_*`, `sheet_*` tools; see [`docs/interfaces/mcp-tools-v1.md`](docs/interfaces/mcp-tools-v1.md)) |
| `/health`, `/healthz` | Readiness probe |

## Storage and Authorization

- **Storage modes**:
  - **Embedded Edge `ObjectBucket` (`BUCKET`)**: Default on `deploy/takoform-edge-v1/` when neither `takosumi_control_api_url` nor `object_storage_api_url` is set; stores workspace files directly inside the provisioned Edge bucket.
  - **Takosumi runtime authorization**: Configure explicit `TAKOSUMI_CONTROL_API_URL`, OIDC sign-in, `APP_CAPSULE_ID`, and `APP_WORKSPACE_ID` / `TAKOS_SPACE_ID`. Each browser storage operation requests a short-lived `storage.object.*` token with `dataScope: "app-shared.v1"`. In this mode `/healthz` validates configuration only (`storageProbed: false`).
  - **Standalone object storage**: Configure `OBJECT_STORAGE_API_URL`, `OBJECT_STORAGE_ACCESS_TOKEN`, optional `OBJECT_STORAGE_KEY_PREFIX`, and `TAKOS_SPACE_ID`.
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

## Verification & Checks

Run the complete portable repository gate before committing:

```bash
bun run check
tofu -chdir=deploy/takoform-edge-v1 validate && tofu -chdir=deploy/takoform-edge-v1 test
tofu -chdir=deploy/cloudflare validate && tofu -chdir=deploy/cloudflare test
docker compose -f deploy/docker/compose.yml config
```

## Security & License

- **Security**: Browser and `/mcp` surfaces fail closed (`503`) when authentication is misconfigured, and write-only OpenTofu `private_inputs_wo` keeps runtime secrets out of `edge_worker_version` state. See [`SECURITY.md`](SECURITY.md) for vulnerability reporting.
- **License**: AGPL-3.0-only. See [`LICENSE`](LICENSE).
