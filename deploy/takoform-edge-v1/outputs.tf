output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = edge_module_worker.worker.name
}

output "worker_version_name" {
  description = "Content-addressed Edge WorkerVersion resource name."
  value       = local.worker_version_name
}

output "launch_url" {
  description = "Canonical HTTPS address assigned by the Edge WorkerEndpoint."
  value       = edge_worker_endpoint.worker.url
}

output "app_url" {
  description = "Canonical Takos Office origin (explicit var.app_url when set, otherwise WorkerEndpoint origin without trailing slash)."
  value       = var.app_url != "" ? var.app_url : trimsuffix(edge_worker_endpoint.worker.url, "/")
}

output "mcp_url" {
  description = "Unified Streamable HTTP MCP endpoint (/mcp)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker_endpoint.worker.url, "/")}/mcp"
}

output "docs_url" {
  description = "Docs editor URL (/docs)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker_endpoint.worker.url, "/")}/docs"
}

output "slide_url" {
  description = "Slides editor URL (/slide)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker_endpoint.worker.url, "/")}/slide"
}

output "sheet_url" {
  description = "Sheets editor URL (/sheet)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker_endpoint.worker.url, "/")}/sheet"
}

output "edge_resource_ids" {
  description = "Host-assigned Edge 1.0.0 resource UIDs created for this Takos Office instance."
  value = {
    worker            = edge_module_worker.worker.id
    worker_bundle     = edge_worker_bundle.worker.id
    worker_version    = edge_worker_version.worker.id
    worker_deployment = edge_worker_deployment.worker.id
    worker_endpoint   = edge_worker_endpoint.worker.id
  }
}

output "storage_bucket_id" {
  description = "Host-assigned Edge ObjectBucket resource UID when embedded Edge storage is active, otherwise null."
  value       = local.use_embedded_bucket ? edge_object_bucket.storage[0].id : null
}
