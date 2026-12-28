output "worker_name" {
  description = "Portable Edge Worker name."
  value       = edge_worker.worker.name
}

output "launch_url" {
  description = "Canonical HTTPS address assigned by the Edge Worker."
  value       = edge_worker.worker.url
}

output "app_url" {
  description = "Canonical Takos Office origin (explicit var.app_url when set, otherwise Edge Worker origin without trailing slash)."
  value       = var.app_url != "" ? var.app_url : trimsuffix(edge_worker.worker.url, "/")
}

output "mcp_url" {
  description = "Unified Streamable HTTP MCP endpoint (/mcp)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker.worker.url, "/")}/mcp"
}

output "docs_url" {
  description = "Docs editor URL (/docs/)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker.worker.url, "/")}/docs/"
}

output "slide_url" {
  description = "Slides editor URL (/slide/)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker.worker.url, "/")}/slide/"
}

output "sheet_url" {
  description = "Sheets editor URL (/sheet/)."
  value       = "${var.app_url != "" ? var.app_url : trimsuffix(edge_worker.worker.url, "/")}/sheet/"
}

output "edge_resource_ids" {
  description = "Host-assigned Edge 2.0.0 resource UIDs created for this Takos Office instance."
  value = merge(
    {
      worker = edge_worker.worker.id
    },
    local.use_embedded_bucket ? {
      storage_bucket = edge_object_bucket.storage[0].id
    } : {},
  )
}

output "storage_bucket_id" {
  description = "Host-assigned Edge ObjectBucket resource UID when embedded Edge storage is active, otherwise null."
  value       = local.use_embedded_bucket ? edge_object_bucket.storage[0].id : null
}
