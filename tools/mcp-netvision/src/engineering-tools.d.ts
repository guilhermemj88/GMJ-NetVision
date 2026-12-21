import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const ENGINEERING_TOOL_NAMES: readonly string[];
export function registerEngineeringTools(
  server: McpServer,
  get: (route: string, timeoutMs?: number) => Promise<unknown>,
): void;
