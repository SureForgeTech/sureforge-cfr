import { McpServer } from '@modelcontextprotocol/server';
import type { CFRService } from '../core/service.js';
import type { EcfrApi } from '../core/ecfr.js';
import type { Logger } from '../logger.js';
import { VERSION } from '../version.js';
import { registerResources } from './resources.js';
import type { IndexAvailability } from './tool-result.js';
import { registerTools } from './tools.js';

/**
 * Build the MCP server. Pure factory: no I/O, no transport, no process state —
 * tests wire it to an in-memory transport. `deps.ecfr` gates the three
 * eCFR-backed tools (get_section_at, diff_issues, redline): absent (the
 * default) the server shape is the ten local-index tools. `deps.availability`
 * says whether the index can answer yet; absent, it always can.
 */
export function buildMcpServer(
  service: CFRService,
  logger: Logger,
  deps?: { readonly ecfr?: EcfrApi; readonly availability?: () => IndexAvailability },
): McpServer {
  const server = new McpServer({ name: 'cfr-free', version: VERSION });
  registerTools(server, service, logger, deps);
  registerResources(server, service, logger, deps?.availability);
  return server;
}
