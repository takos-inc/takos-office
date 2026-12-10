variable "project_name" {
  description = "Unique resource-name prefix for this Takos Office installation in the target Edge Space."
  type        = string
  default     = "takos-office"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with an alphanumeric character."
  }
}

variable "app_url" {
  description = "Optional explicit canonical HTTPS origin (no trailing slash). Leave empty to derive URLs from the assigned WorkerEndpoint."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = var.app_url == "" || can(regex("^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", var.app_url))
    error_message = "app_url must be empty or a lowercase https origin with no port, path, query, fragment, or trailing slash."
  }
}

variable "worker_manifest_url" {
  description = "Public HTTPS URL of the WorkerBundle/1.0.0 JSON manifest containing Takos Office with embedded Docs/Slide/Sheet SPAs (direct HTTP 200, zero redirects, identity encoding)."
  type        = string
  default     = "https://raw.githubusercontent.com/takos-inc/takos-office/27ab32e14fea663221a77bfbc1646ad136e3b63d/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  nullable    = false

  validation {
    condition = (
      length(var.worker_manifest_url) <= 8192 &&
      can(regex("^https://[A-Za-z0-9][A-Za-z0-9.-]*\\.[A-Za-z0-9-]+(/[^?#[:space:]]*)?$", var.worker_manifest_url)) &&
      !can(regex("^https://[0-9]+(\\.[0-9]+){3}(/|$)", var.worker_manifest_url)) &&
      !can(regex("^https://[^/:?#]+\\.(localhost|local|internal|lan|home\\.arpa|test|invalid|example)(/|$)", lower(var.worker_manifest_url)))
    )
    error_message = "worker_manifest_url must be a public-DNS https URL with no port, credentials, query, or fragment."
  }
}

variable "worker_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of the WorkerBundle/1.0.0 JSON manifest bytes."
  type        = string
  default     = "4aec7f22d472d634122003b5a4966a6a28efbdce095efa769706b846f94373c8"
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.worker_manifest_sha256))
    error_message = "worker_manifest_sha256 must be a 64-character lowercase hexadecimal SHA-256 digest."
  }
}

variable "takosumi_control_api_url" {
  description = "Optional explicit HTTPS base URL of the Takosumi Core API for per-request app-shared storage authorization."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = trimspace(var.takosumi_control_api_url) == "" || can(regex("^https://[^/?#@[:space:]]+(/[^?#[:space:]]*)?$", trimspace(var.takosumi_control_api_url)))
    error_message = "takosumi_control_api_url must be empty or a credential-free HTTPS base URL without query or fragment."
  }
}

variable "object_storage_api_url" {
  description = "Optional standalone object-storage API base URL (e.g. https://storage.example.com/o)."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = trimspace(var.object_storage_api_url) == "" || can(regex("^https://[^[:space:]]+$", trimspace(var.object_storage_api_url)))
    error_message = "object_storage_api_url must be empty or an https URL."
  }
}

variable "object_storage_access_token" {
  description = "Optional bearer token for standalone object storage and MCP. Delivered write-only."
  type        = string
  default     = ""
  sensitive   = true
  nullable    = false
}

variable "object_storage_key_prefix" {
  description = "Optional object key prefix for isolating Office records."
  type        = string
  default     = ""
  nullable    = false
}

variable "object_storage_workspace_id" {
  description = "Storage namespace / Workspace identifier (bound as APP_WORKSPACE_ID and TAKOS_SPACE_ID)."
  type        = string
  default     = ""
  nullable    = false
}

variable "app_capsule_id" {
  description = "Installed app/Capsule ID matched against browser sign-in claims and Interface OAuth evidence."
  type        = string
  default     = ""
  nullable    = false
}

variable "takosumi_accounts_issuer_url" {
  description = "Bare HTTPS OIDC issuer origin for browser sign-in and MCP Interface OAuth."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = trimspace(var.takosumi_accounts_issuer_url) == "" || can(regex("^https://[^/?#@[:space:]]+/?$", trimspace(var.takosumi_accounts_issuer_url)))
    error_message = "takosumi_accounts_issuer_url must be empty or a bare-origin https URL."
  }
}

variable "takosumi_accounts_client_id" {
  description = "Public PKCE OIDC client ID registered for this Office instance."
  type        = string
  default     = ""
  nullable    = false
}

variable "takosumi_accounts_client_secret" {
  description = "Optional confidential OIDC client secret. Delivered write-only."
  type        = string
  default     = ""
  sensitive   = true
  nullable    = false
}

variable "takosumi_accounts_redirect_uri" {
  description = "Optional registered OIDC callback URI (<app_url>/api/auth/callback)."
  type        = string
  default     = ""
  nullable    = false

  validation {
    condition     = trimspace(var.takosumi_accounts_redirect_uri) == "" || can(regex("^https://[^/?#@[:space:]]+/api/auth/callback$", trimspace(var.takosumi_accounts_redirect_uri)))
    error_message = "takosumi_accounts_redirect_uri must be empty or an HTTPS /api/auth/callback URI."
  }
}

variable "takosumi_accounts_owner_sub" {
  description = "Optional pairwise owner subject metadata from OIDC registration."
  type        = string
  default     = ""
  nullable    = false
}

variable "app_session_secret" {
  description = "Optional HMAC secret (>= 16 chars) sealing browser session cookies. Leave empty to generate once via random_bytes; supply explicitly for zero-secret state."
  type        = string
  default     = ""
  sensitive   = true
  nullable    = false

  validation {
    condition     = trimspace(var.app_session_secret) == "" || length(trimspace(var.app_session_secret)) >= 16
    error_message = "app_session_secret must be empty or at least 16 characters."
  }
}

variable "mcp_auth_token" {
  description = "Optional standalone bearer token protecting /mcp. Delivered write-only."
  type        = string
  default     = ""
  sensitive   = true
  nullable    = false
}

variable "allow_unauthenticated_access" {
  description = "Serve the Office editors without browser sign-in. Disabled by default."
  type        = bool
  default     = false
  nullable    = false
}

variable "mcp_allow_unauthenticated" {
  description = "Serve /mcp without authentication (local/private testing only). Disabled by default."
  type        = bool
  default     = false
  nullable    = false
}

variable "private_inputs_version" {
  description = "Opaque rotation marker bound to edge_worker_version.private_inputs_wo_version. Bump whenever rotating any write-only secret."
  type        = string
  default     = "1"
  nullable    = false

  validation {
    condition     = trimspace(var.private_inputs_version) != "" && length(var.private_inputs_version) <= 128
    error_message = "private_inputs_version must be a non-empty string of at most 128 characters."
  }
}
