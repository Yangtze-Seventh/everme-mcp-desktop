#!/usr/bin/env node
// Copyright 2026 Evermind AI
// SPDX-License-Identifier: Apache-2.0

/**
 * Stdio MCP entry point for desktop AI hosts (Claude Desktop, Codex).
 *
 * Lifecycle:
 *   1. `everme-mcp-desktop-install` writes our mcpServers entry into the
 *      host's config and provisions ~/.everme/desktop.env with the user's
 *      emk key (0600).
 *   2. The host (Claude Desktop / Codex) spawns this script as a child
 *      process and speaks MCP over stdio.
 *   3. config.loadDesktopEnv() reads ~/.everme/desktop.env, fills in the
 *      Bearer credential, and plants the placeholder AGENT_ID needed by
 *      the SDK's resolveConfig.
 *   4. We hand off to memory-mcp's createMcpServer — same tool surface
 *      (mem_search, mem_context, mem_save_turn), same wire shape — so a
 *      user who already trusts that server gets exactly the same runtime
 *      semantics here.
 *
 * Errors at boot (missing emk, network unreachable) are reported on
 * stderr and the process exits 1 — the host surfaces it to the user as
 * a server-failed-to-start banner.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "../src/mcp.js";
import { loadDesktopEnv } from "../src/config.js";

// stderr-only logger — stdout is reserved for MCP protocol frames.
const logger = {
  info: (...a) => console.error("[everme-mcp-desktop]", ...a),
  warn: (...a) => console.error("[everme-mcp-desktop]", ...a),
};

(async () => {
  loadDesktopEnv();

  let server, dispose;
  try {
    ({ server, dispose } = createMcpServer({ logger }));
  } catch (err) {
    console.error(`[everme-mcp-desktop] boot failed: ${err?.message || err}`);
    console.error(
      `[everme-mcp-desktop] hint: run \`npx -y @everme/mcp-desktop everme-mcp-desktop-install\` ` +
        `to (re-)provision credentials.`,
    );
    process.exit(1);
  }

  const transport = new StdioServerTransport();
  try {
    await server.connect(transport);
    logger.info("connected to host via stdio");
  } catch (err) {
    console.error(`[everme-mcp-desktop] transport connect failed: ${err?.message || err}`);
    process.exit(1);
  }

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.once(sig, async () => {
      logger.info(`received ${sig}, closing`);
      try {
        await dispose();
      } catch (err) {
        logger.warn(`dispose failed: ${err?.message || err}`);
      }
      await server.close().catch(() => {});
      process.exit(0);
    });
  }
})();
