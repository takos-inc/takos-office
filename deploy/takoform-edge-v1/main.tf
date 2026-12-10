terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
    random = {
      source  = "registry.opentofu.org/hashicorp/random"
      version = "= 3.9.0"
    }
  }
}

locals {
  worker_artifact = {
    url    = var.worker_manifest_url
    sha256 = var.worker_manifest_sha256
  }

  accounts_issuer_url      = trimsuffix(trimspace(var.takosumi_accounts_issuer_url), "/")
  accounts_client_id       = trimspace(var.takosumi_accounts_client_id)
  accounts_owner_sub       = trimspace(var.takosumi_accounts_owner_sub)
  redirect_uri             = trimspace(var.takosumi_accounts_redirect_uri)
  takosumi_control_api_url = trimspace(var.takosumi_control_api_url)
  storage_api_url          = trimspace(var.object_storage_api_url)
  storage_key_prefix       = trimspace(var.object_storage_key_prefix)
  workspace_id             = trimspace(var.object_storage_workspace_id)
  capsule_id               = trimspace(var.app_capsule_id)

  has_oidc                = local.accounts_issuer_url != "" && local.accounts_client_id != ""
  has_session_secret_var  = nonsensitive(trimspace(var.app_session_secret) != "")
  has_client_secret_var   = nonsensitive(trimspace(var.takosumi_accounts_client_secret) != "")
  has_storage_token       = nonsensitive(trimspace(var.object_storage_access_token) != "")
  has_mcp_auth_token      = nonsensitive(trimspace(var.mcp_auth_token) != "")
  allocate_session_secret = local.has_oidc && !local.has_session_secret_var
  session_secret          = local.has_session_secret_var ? trimspace(var.app_session_secret) : (local.allocate_session_secret ? random_bytes.app_session_secret[0].hex : "")

  has_runtime_storage        = local.takosumi_control_api_url != ""
  has_standalone_storage_url = local.storage_api_url != ""
  has_standalone_storage     = local.has_standalone_storage_url && local.has_storage_token
  use_embedded_bucket        = !local.has_runtime_storage && !local.has_standalone_storage_url && !local.has_storage_token
  storage_bucket_name        = "${var.project_name}-storage"
  effective_space_id         = local.workspace_id != "" ? local.workspace_id : (local.use_embedded_bucket ? "default" : "")

  has_interface_oauth     = local.accounts_issuer_url != "" && local.capsule_id != ""
  has_static_public_url   = var.app_url != "" || local.redirect_uri != ""
  allocate_mcp_auth_token = !local.has_mcp_auth_token && !var.mcp_allow_unauthenticated && !(local.has_interface_oauth && local.has_static_public_url)
  effective_mcp_token     = local.has_mcp_auth_token ? trimspace(var.mcp_auth_token) : (local.allocate_mcp_auth_token ? random_bytes.mcp_auth_token[0].hex : "")
  deliver_mcp_auth_token  = local.has_mcp_auth_token || local.allocate_mcp_auth_token

  worker_handlers = ["fetch"]

  # Office embeds the Docs, Slide, and Sheet SPAs inside the Worker bundle.
  worker_vars = merge(
    {
      TAKOS_NATIVE_RENDERING = "0"
    },
    var.app_url != "" ? { APP_URL = var.app_url } : {},
    local.takosumi_control_api_url != "" ? { TAKOSUMI_CONTROL_API_URL = local.takosumi_control_api_url } : {},
    local.storage_api_url != "" ? { OBJECT_STORAGE_API_URL = local.storage_api_url } : {},
    local.storage_key_prefix != "" ? { OBJECT_STORAGE_KEY_PREFIX = local.storage_key_prefix } : {},
    local.workspace_id != "" ? { APP_WORKSPACE_ID = local.workspace_id } : {},
    local.effective_space_id != "" ? { TAKOS_SPACE_ID = local.effective_space_id } : {},
    local.capsule_id != "" ? { APP_CAPSULE_ID = local.capsule_id } : {},
    local.accounts_issuer_url != "" ? { OIDC_ISSUER_URL = local.accounts_issuer_url } : {},
    local.has_oidc ? { OIDC_CLIENT_ID = local.accounts_client_id } : {},
    local.has_oidc && local.redirect_uri != "" ? { OIDC_REDIRECT_URI = local.redirect_uri } : {},
    local.has_oidc && local.accounts_owner_sub != "" ? { OIDC_OWNER_SUB = local.accounts_owner_sub } : {},
    var.allow_unauthenticated_access ? { ALLOW_UNAUTHENTICATED_ACCESS = "1" } : {},
    var.mcp_allow_unauthenticated ? { MCP_ALLOW_UNAUTHENTICATED = "1" } : {},
  )

  worker_private_names = sort(concat(
    local.has_oidc ? ["APP_SESSION_SECRET"] : [],
    local.has_oidc && local.has_client_secret_var ? ["OIDC_CLIENT_SECRET"] : [],
    local.has_storage_token ? ["OBJECT_STORAGE_ACCESS_TOKEN"] : [],
    local.deliver_mcp_auth_token ? ["MCP_AUTH_TOKEN"] : [],
  ))

  worker_private_inputs = merge(
    local.has_oidc ? { APP_SESSION_SECRET = local.session_secret } : {},
    local.has_oidc && local.has_client_secret_var ? { OIDC_CLIENT_SECRET = trimspace(var.takosumi_accounts_client_secret) } : {},
    local.has_storage_token ? { OBJECT_STORAGE_ACCESS_TOKEN = trimspace(var.object_storage_access_token) } : {},
    local.deliver_mcp_auth_token ? { MCP_AUTH_TOKEN = local.effective_mcp_token } : {},
  )

  worker_bundle_revision = substr(sha256(jsonencode(local.worker_artifact)), 0, 16)

  worker_version_name = "${var.project_name}-ver-${substr(sha256(jsonencode({
    bundle                 = local.worker_bundle_revision
    handlers               = local.worker_handlers
    vars                   = local.worker_vars
    private_names          = local.worker_private_names
    private_inputs_version = var.private_inputs_version
    bucket_binding         = local.use_embedded_bucket ? local.storage_bucket_name : ""
  })), 0, 16)}"
}

resource "random_bytes" "app_session_secret" {
  count  = local.allocate_session_secret ? 1 : 0
  length = 32
}

resource "random_bytes" "mcp_auth_token" {
  count  = local.allocate_mcp_auth_token ? 1 : 0
  length = 32
}

resource "edge_module_worker" "worker" {
  name = var.project_name
}

resource "edge_object_bucket" "storage" {
  count = local.use_embedded_bucket ? 1 : 0
  name  = local.storage_bucket_name
}

resource "edge_worker_bundle" "worker" {
  name = "${var.project_name}-bundle-${local.worker_bundle_revision}"
  spec = {
    artifact = local.worker_artifact
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "edge_worker_version" "worker" {
  name                      = local.worker_version_name
  private_inputs_wo         = length(local.worker_private_names) > 0 ? local.worker_private_inputs : null
  private_inputs_wo_version = length(local.worker_private_names) > 0 ? var.private_inputs_version : null

  spec = {
    worker = {
      resource_uid = edge_module_worker.worker.id
    }
    bundle = {
      resource_uid = edge_worker_bundle.worker.id
    }
    handlers                = local.worker_handlers
    vars_json               = jsonencode(local.worker_vars)
    required_sensitive_vars = local.worker_private_names
    bucket_bindings = local.use_embedded_bucket ? [{
      name     = "BUCKET"
      resource = { resource_uid = edge_object_bucket.storage[0].id }
    }] : []
  }

  lifecycle {
    create_before_destroy = true

    precondition {
      condition     = var.allow_unauthenticated_access || local.has_oidc
      error_message = "Office UI requires OIDC (takosumi_accounts_issuer_url + takosumi_accounts_client_id) unless allow_unauthenticated_access = true."
    }

    precondition {
      condition     = local.has_runtime_storage || local.has_standalone_storage || local.use_embedded_bucket
      error_message = "Standalone object storage requires both object_storage_api_url and object_storage_access_token; leave both empty to use the embedded Edge ObjectBucket."
    }

    precondition {
      condition     = !local.has_runtime_storage || (local.has_oidc && local.capsule_id != "" && local.workspace_id != "")
      error_message = "Runtime storage mode (takosumi_control_api_url) requires OIDC plus app_capsule_id and object_storage_workspace_id."
    }

    precondition {
      condition     = local.deliver_mcp_auth_token || local.has_interface_oauth || var.mcp_allow_unauthenticated
      error_message = "Unified /mcp requires mcp_auth_token, Interface OAuth (takosumi_accounts_issuer_url + app_capsule_id), or explicit mcp_allow_unauthenticated = true."
    }

    precondition {
      condition     = local.redirect_uri == "" || var.app_url == "" || local.redirect_uri == "${var.app_url}/api/auth/callback"
      error_message = "takosumi_accounts_redirect_uri must equal <app_url>/api/auth/callback when app_url is set."
    }
  }
}

resource "edge_worker_deployment" "worker" {
  name = "${var.project_name}-deployment"
  spec = {
    worker = {
      resource_uid = edge_module_worker.worker.id
    }
    versions = [
      {
        worker_version = {
          resource_uid = edge_worker_version.worker.id
        }
        weight = 10000
      },
    ]
  }
}

resource "edge_worker_endpoint" "worker" {
  name = "${var.project_name}-endpoint"
  spec = {
    worker = {
      resource_uid = edge_module_worker.worker.id
    }
  }

  depends_on = [edge_worker_deployment.worker]
}
