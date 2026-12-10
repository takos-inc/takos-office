output "launch_url" {
  description = "Public HTTPS origin of this Takos Office instance."
  value       = var.app_url
}

output "mcp_url" {
  description = "Unified Streamable HTTP MCP endpoint (/mcp)."
  value       = "${var.app_url}/mcp"
}

output "docs_url" {
  description = "Docs editor URL (/docs)."
  value       = "${var.app_url}/docs"
}

output "slide_url" {
  description = "Slides editor URL (/slide)."
  value       = "${var.app_url}/slide"
}

output "sheet_url" {
  description = "Sheets editor URL (/sheet)."
  value       = "${var.app_url}/sheet"
}

output "worker_name" {
  description = "Cloudflare Worker script name."
  value       = cloudflare_workers_script.worker.script_name
}

output "cloudflare_resource_ids" {
  description = "Cloudflare resource identifiers created for this instance."
  value = {
    worker        = cloudflare_workers_script.worker.id
    custom_domain = try(cloudflare_workers_custom_domain.app[0].hostname, null)
  }
}
