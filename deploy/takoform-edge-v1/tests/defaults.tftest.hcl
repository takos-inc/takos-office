mock_provider "edge" {
  mock_resource "edge_worker_endpoint" {
    defaults = {
      hostname = "v1-mockoffice.apps.takoserver.com"
      url      = "https://v1-mockoffice.apps.takoserver.com/"
    }
  }
}

mock_provider "random" {
  mock_resource "random_bytes" {
    defaults = {
      hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  }
}

run "one_tap_oidc_install_uses_pinned_manifest_defaults" {
  command = plan

  variables {
    app_capsule_id               = "cap_office_demo"
    object_storage_workspace_id  = "ws_office_demo"
    takosumi_accounts_issuer_url = "https://accounts.takos.jp"
    takosumi_accounts_client_id  = "office-public-client"
    takosumi_accounts_owner_sub  = "owner_sub_demo"
  }

  assert {
    condition     = edge_module_worker.worker.name == "takos-office"
    error_message = "Default project_name must be takos-office."
  }

  assert {
    condition     = startswith(edge_worker_bundle.worker.spec.artifact.url, "https://raw.githubusercontent.com/takos-inc/takos-office/")
    error_message = "Default worker_manifest_url must point to pinned raw.githubusercontent.com artifact."
  }

  assert {
    condition     = length(edge_object_bucket.storage) == 1
    error_message = "Default 1-tap install must provision an embedded Edge ObjectBucket."
  }
}
