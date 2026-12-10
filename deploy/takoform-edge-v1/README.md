# Takos Office on `takos-inc/edge` `1.0.1`

This OpenTofu module deploys the unified Takos Office Worker (Shell, Docs, Slides, Sheets, and `/mcp`) onto any Takoform v1 (`takoform.com/v1`) Host implementing Edge Forms `1.0.0` using `registry.opentofu.org/takos-inc/edge` `~> 1.0`.

## Resources provisioned

- `edge_module_worker` — portable Worker identity
- `edge_worker_bundle`, `edge_worker_version` (using write-only `private_inputs_wo` + `private_inputs_wo_version`), and `edge_worker_deployment`
- `edge_worker_endpoint` (`depends_on = [edge_worker_deployment.worker]`) — assigns the canonical HTTPS endpoint URL

Because `bun run build` embeds all three Vite SPAs (Docs, Slides, Sheets) and web-app assets into `dist/worker.js`, Takos Office needs no separate static asset bundle or database resource; document persistence uses an external `storage.object` service (`takosumi_control_api_url` for Takosumi runtime authorization or standalone `object_storage_api_url` + `object_storage_access_token`).

## Artifact manifest format

Publish `dist/worker.js` and a strict direct HTTP 200 JSON manifest (`worker-manifest.json`, zero redirects, identity encoding) to a public HTTPS origin:

```json
{
  "entrypoint": "worker.js",
  "files": [
    {
      "path": "worker.js",
      "url": "https://artifacts.example.com/takos-office/v0.3.1/worker.js",
      "sha256": "<64-hex-sha256>",
      "mediaType": "application/javascript+module"
    }
  ]
}
```

## CLI quickstart

```bash
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<host-bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"
export TF_VAR_worker_manifest_url="https://artifacts.example.com/takos-office/v0.3.1/worker-manifest.json"
export TF_VAR_worker_manifest_sha256="<64-hex-sha256-of-manifest>"
export TF_VAR_app_capsule_id="<capsule-id>"
export TF_VAR_object_storage_workspace_id="<workspace-id>"
export TF_VAR_takosumi_control_api_url="https://api.takosumi.com"
export TF_VAR_takosumi_accounts_issuer_url="https://accounts.example.com"
export TF_VAR_takosumi_accounts_client_id="<oidc-client-id>"
export TF_VAR_app_session_secret="$(openssl rand -hex 32)"

tofu -chdir=deploy/takoform-edge-v1 init
tofu -chdir=deploy/takoform-edge-v1 apply
```

## Validation

```bash
tofu -chdir=deploy/takoform-edge-v1 init -backend=false
tofu -chdir=deploy/takoform-edge-v1 validate
tofu -chdir=deploy/takoform-edge-v1 test
```
