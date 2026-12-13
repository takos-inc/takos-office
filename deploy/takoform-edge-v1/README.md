# Takos Office on `takos-inc/edge` `1.0.1`

This OpenTofu module deploys the unified Takos Office Worker (Shell, Docs, Slides, Sheets, and `/mcp`) onto any Takoform v1 (`takoform.com/v1`) Host implementing Edge Forms `1.0.0` using `registry.opentofu.org/takos-inc/edge` `~> 1.0` (locked at `1.0.1`).

## Resources Provisioned

- `edge_module_worker` — portable Worker identity
- `edge_object_bucket` (`BUCKET`) — embedded document storage provisioned automatically when neither `takosumi_control_api_url` nor `object_storage_api_url`/`object_storage_access_token` is supplied
- `edge_worker_bundle`, `edge_worker_version` (using write-only `private_inputs_wo` + `private_inputs_wo_version`), and `edge_worker_deployment`
- `edge_worker_endpoint` (`depends_on = [edge_worker_deployment.worker]`) — assigns the canonical HTTPS endpoint URL

Because `bun run build` embeds all three Vite SPAs (Docs, Slides, Sheets) and web-app assets into `dist/worker.js`, Takos Office needs no separate static asset bundle or SQL database.

## Pinned Artifacts & Takosumi v2.6 1-Tap Install

`variables.tf` pins the immutable `v0.3.2` `WorkerBundle/1.0.0` JSON manifest by commit SHA and SHA-256 digest (direct HTTP 200, zero redirects, `identity` encoding). Install directly via Takosumi:

```text
https://app.takosumi.com/install?git=https%3A%2F%2Fgithub.com%2Ftakos-inc%2Ftakos-office.git&path=deploy%2Ftakoform-edge-v1
```

To deploy a custom build instead, publish `dist/worker.js` and a strict JSON manifest (`worker-manifest.json`, zero redirects, identity encoding) to a public HTTPS origin and override `worker_manifest_url` and `worker_manifest_sha256`:

```json
{
  "entrypoint": "worker.js",
  "files": [
    {
      "path": "worker.js",
      "url": "https://artifacts.example.com/takos-office/worker.js",
      "sha256": "<64-hex-sha256>",
      "mediaType": "application/javascript+module"
    }
  ]
}
```

## Secrets & Write-Only Rotation

All secrets (`APP_SESSION_SECRET`, optional `OIDC_CLIENT_SECRET`, optional `OBJECT_STORAGE_ACCESS_TOKEN`, and `MCP_AUTH_TOKEN`) are delivered via OpenTofu write-only `private_inputs_wo` + `private_inputs_wo_version` and are never stored in `edge_worker_version` state.

- **1-tap default**: Leaving `app_session_secret` (and `mcp_auth_token` when no static OIDC audience is configured) empty generates 32-byte random keys once via `random_bytes`.
- **Zero-secret OpenTofu state**: Supply `app_session_secret` and `mcp_auth_token` explicitly via `TF_VAR_*` so `random_bytes` count drops to `0`.
- **Rotating secrets**: Pass updated values and increment `private_inputs_version`.

## CLI Quickstart

```bash
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<host-bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"
export TF_VAR_takosumi_accounts_issuer_url="https://accounts.example.com"
export TF_VAR_takosumi_accounts_client_id="<oidc-client-id>"
export TF_VAR_app_session_secret="$(openssl rand -hex 32)"
export TF_VAR_mcp_auth_token="$(openssl rand -hex 32)"

tofu -chdir=deploy/takoform-edge-v1 init
tofu -chdir=deploy/takoform-edge-v1 apply
```

To connect external Takosumi runtime storage instead of the embedded `edge_object_bucket`, also pass `TF_VAR_takosumi_control_api_url`, `TF_VAR_app_capsule_id`, and `TF_VAR_object_storage_workspace_id`.

## Validation

```bash
tofu -chdir=deploy/takoform-edge-v1 init -backend=false -lockfile=readonly
tofu -chdir=deploy/takoform-edge-v1 validate
tofu -chdir=deploy/takoform-edge-v1 test
```
