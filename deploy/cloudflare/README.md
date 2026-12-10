# Takos Office on Direct Cloudflare (`cloudflare/cloudflare` `5.19.1`)

Deploys the unified Takos Office Worker (`dist/worker.js`, embedding Docs, Slides, and Sheets SPAs) directly to a Cloudflare account with either `workers.dev` or a Workers Custom Domain.

## Deploy

```bash
bun install --frozen-lockfile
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

For custom domains, pass `app_url="https://office.example.com"` and `cloudflare_zone_id="<32-hex-zone-id>"`.

## Validation

```bash
tofu -chdir=deploy/cloudflare init -backend=false
tofu -chdir=deploy/cloudflare validate
tofu -chdir=deploy/cloudflare test
```
