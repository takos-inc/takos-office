mock_provider "cloudflare" {}
mock_provider "random" {}

variables {
  cloudflare_account_id        = "00000000000000000000000000000000"
  cloudflare_workers_subdomain = "example-sub"
  project_name                 = "demo-office"
  app_url                      = "https://demo-office.example-sub.workers.dev"
  worker_bundle_path           = "tests/fixtures/worker.js"
  object_storage_api_url       = "https://storage.example.com/o"
  object_storage_access_token  = "standalone-storage-token-0123456789"
  object_storage_workspace_id  = "ws_demo"
  app_capsule_id               = "cap_demo"
  takosumi_accounts_issuer_url = "https://accounts.example.com"
  takosumi_accounts_client_id  = "office-client"
}

run "workers_dev_install_succeeds" {
  command = plan

  assert {
    condition = (
      output.launch_url == "https://demo-office.example-sub.workers.dev" &&
      output.mcp_url == "https://demo-office.example-sub.workers.dev/mcp" &&
      output.docs_url == "https://demo-office.example-sub.workers.dev/docs" &&
      output.slide_url == "https://demo-office.example-sub.workers.dev/slide" &&
      output.sheet_url == "https://demo-office.example-sub.workers.dev/sheet" &&
      cloudflare_workers_script_subdomain.worker.enabled == true &&
      length(cloudflare_workers_custom_domain.app) == 0
    )
    error_message = "workers.dev install must expose all Office URLs and enable workers.dev."
  }
}

run "custom_domain_disables_workers_dev" {
  command = plan

  variables {
    app_url            = "https://office.example.com"
    cloudflare_zone_id = "11111111111111111111111111111111"
  }

  assert {
    condition     = cloudflare_workers_script_subdomain.worker.enabled == false && cloudflare_workers_custom_domain.app[0].hostname == "office.example.com"
    error_message = "Custom domain install must disable workers.dev and bind the custom domain."
  }
}

run "rejects_missing_storage" {
  command = plan

  variables {
    object_storage_api_url      = ""
    object_storage_access_token = ""
  }

  expect_failures = [
    cloudflare_workers_script.worker,
  ]
}
