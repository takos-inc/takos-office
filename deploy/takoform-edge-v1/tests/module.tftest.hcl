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

variables {
  project_name           = "demo-office"
  worker_manifest_url    = "https://artifacts.takos.jp/takos-office/v0.3.2/worker-manifest.json"
  worker_manifest_sha256 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}

run "embedded_bucket_oidc_install_succeeds" {
  command = apply

  variables {
    app_capsule_id               = "cap_office_demo"
    object_storage_workspace_id  = "ws_office_demo"
    takosumi_accounts_issuer_url = "https://accounts.takos.jp"
    takosumi_accounts_client_id  = "office-public-client"
    takosumi_accounts_owner_sub  = "owner_sub_demo"
  }

  assert {
    condition     = edge_module_worker.worker.name == "demo-office" && length(edge_object_bucket.storage) == 1 && length(random_bytes.app_session_secret) == 1 && length(random_bytes.mcp_auth_token) == 1
    error_message = "1-tap Edge install must provision an embedded ObjectBucket, session secret, and fail-closed MCP token."
  }

  assert {
    condition = (
      length(edge_worker_version.worker.spec.bucket_bindings) == 1 &&
      one(edge_worker_version.worker.spec.bucket_bindings).name == "BUCKET" &&
      one(edge_worker_version.worker.spec.bucket_bindings).resource.resource_uid == edge_object_bucket.storage[0].id &&
      output.storage_bucket_id == edge_object_bucket.storage[0].id
    )
    error_message = "Embedded Edge ObjectBucket must be bound as BUCKET."
  }

  assert {
    condition = (
      jsondecode(edge_worker_version.worker.spec.vars_json).TAKOS_NATIVE_RENDERING == "0" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).APP_CAPSULE_ID == "cap_office_demo" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).APP_WORKSPACE_ID == "ws_office_demo" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).TAKOS_SPACE_ID == "ws_office_demo" &&
      toset(edge_worker_version.worker.spec.required_sensitive_vars) == toset(["APP_SESSION_SECRET", "MCP_AUTH_TOKEN"])
    )
    error_message = "Embedded bucket OIDC install must wire workspace/capsule IDs and write-only secrets."
  }
}

run "runtime_storage_oidc_install_succeeds" {
  command = apply

  variables {
    app_url                      = "https://office.takos.jp"
    app_capsule_id               = "cap_office_demo"
    object_storage_workspace_id  = "ws_office_demo"
    takosumi_control_api_url     = "https://api.takosumi.com"
    takosumi_accounts_issuer_url = "https://accounts.takos.jp"
    takosumi_accounts_client_id  = "office-public-client"
  }

  assert {
    condition     = edge_module_worker.worker.name == "demo-office" && length(edge_object_bucket.storage) == 0 && length(random_bytes.app_session_secret) == 1 && length(random_bytes.mcp_auth_token) == 0
    error_message = "Runtime storage mode with explicit app_url must omit embedded bucket and rely on Interface OAuth."
  }

  assert {
    condition = (
      jsondecode(edge_worker_version.worker.spec.vars_json).TAKOS_NATIVE_RENDERING == "0" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).TAKOSUMI_CONTROL_API_URL == "https://api.takosumi.com" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).APP_CAPSULE_ID == "cap_office_demo" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).APP_WORKSPACE_ID == "ws_office_demo" &&
      jsondecode(edge_worker_version.worker.spec.vars_json).TAKOS_SPACE_ID == "ws_office_demo" &&
      toset(edge_worker_version.worker.spec.required_sensitive_vars) == toset(["APP_SESSION_SECRET"])
    )
    error_message = "Runtime storage variables and APP_SESSION_SECRET must be wired cleanly."
  }

  assert {
    condition = (
      length(output.edge_resource_ids) == 5 &&
      output.storage_bucket_id == null &&
      output.launch_url == "https://v1-mockoffice.apps.takoserver.com/" &&
      output.mcp_url == "https://office.takos.jp/mcp" &&
      output.docs_url == "https://office.takos.jp/docs" &&
      output.slide_url == "https://office.takos.jp/slide" &&
      output.sheet_url == "https://office.takos.jp/sheet"
    )
    error_message = "All 5 Edge resources and Office URL outputs must resolve cleanly."
  }
}

run "standalone_storage_and_explicit_secrets_keep_random_empty" {
  command = plan

  variables {
    app_url                      = "https://office.takos.jp"
    object_storage_api_url       = "https://storage.takos.jp/o"
    object_storage_access_token  = "standalone-storage-token-0123456789"
    object_storage_workspace_id  = "ws_standalone"
    mcp_auth_token               = "standalone-mcp-token-0123456789"
    allow_unauthenticated_access = true
    private_inputs_version       = "2"
  }

  assert {
    condition     = length(edge_object_bucket.storage) == 0 && length(random_bytes.app_session_secret) == 0 && length(random_bytes.mcp_auth_token) == 0 && toset(edge_worker_version.worker.spec.required_sensitive_vars) == toset(["MCP_AUTH_TOKEN", "OBJECT_STORAGE_ACCESS_TOKEN"])
    error_message = "Standalone storage and MCP tokens must be delivered write-only without random_bytes."
  }
}

run "rejects_partial_standalone_storage_configuration" {
  command = plan

  variables {
    object_storage_api_url       = "https://storage.takos.jp/o"
    allow_unauthenticated_access = true
    mcp_allow_unauthenticated    = true
  }

  expect_failures = [
    edge_worker_version.worker,
  ]
}

run "rejects_missing_auth_without_explicit_opt_in" {
  command = plan

  variables {
    object_storage_api_url      = "https://storage.takos.jp/o"
    object_storage_access_token = "standalone-storage-token-0123456789"
    mcp_auth_token              = "standalone-mcp-token-0123456789"
  }

  expect_failures = [
    edge_worker_version.worker,
  ]
}
