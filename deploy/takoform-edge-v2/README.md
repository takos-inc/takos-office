# Takos Office on `takos-inc/edge` `~> 2.0`

This OpenTofu module deploys the unified Takos Office Worker (Shell, Docs, Slides, Sheets, and `/mcp`) onto any Takoform Host implementing Edge Forms `2.0.0` using `registry.opentofu.org/takos-inc/edge` `~> 2.0`.

## Resources provisioned

- `edge_worker`: in-place blue/green Worker with `code.manifest` (`moduleType: "esm"`), write-only secrets (`private_inputs_wo` + `private_inputs_wo_version`), and Host-assigned canonical HTTPS `url`
- `edge_object_bucket` (`BUCKET`, standard `R2Bucket` binding): provisioned by default for one-tap self-contained storage when neither `takosumi_control_api_url` nor standalone `object_storage_api_url` + `object_storage_access_token` is supplied

Because `scripts/build-edge-worker.ts` bundles all three Vite SPAs (Docs, Slides, Sheets) into modular ES modules (`index.mjs`, `assets-docs.mjs`, `assets-slide.mjs`, `assets-sheet.mjs`), Takos Office needs no separate static asset bundle or database resource.

## Artifact regeneration

```bash
bun run build:spa
EDGE_V2_ARTIFACT_BASE_URL=https://raw.githubusercontent.com/takos-inc/takos-office/<artifact-commit>/deploy/takoform-edge-v2/artifacts/worker \\
  bun scripts/build-edge-worker.ts
```

This emits `deploy/takoform-edge-v2/artifacts/worker/*.mjs` and `deploy/takoform-edge-v2/artifacts/worker-manifest.json` (`moduleType: "esm"`).
The script requires a 40-character source commit SHA in the artifact URL. Commit the generated worker files first, regenerate the manifest with that commit SHA, then commit the manifest and point `worker_manifest_url` at the immutable raw URL for that manifest commit. Update `worker_manifest_sha256` to the exact manifest bytes. Do not use `main` or `HEAD` for either URL.

## CLI quickstart

```bash
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<host-bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"
export TF_VAR_app_capsule_id="<capsule-id>"
export TF_VAR_object_storage_workspace_id="<workspace-id>"
export TF_VAR_takosumi_accounts_issuer_url="https://accounts.example.com"
export TF_VAR_takosumi_accounts_client_id="<oidc-client-id>"
export TF_VAR_app_session_secret="$(openssl rand -hex 32)"

tofu -chdir=deploy/takoform-edge-v2 init
tofu -chdir=deploy/takoform-edge-v2 apply
```

## Validation

```bash
tofu -chdir=deploy/takoform-edge-v2 init -backend=false
tofu -chdir=deploy/takoform-edge-v2 validate
tofu -chdir=deploy/takoform-edge-v2 test
```
