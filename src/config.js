/**
 * Config loader for the desktop MCP server.
 *
 * Source precedence (highest first):
 *   1. process.env (set by the host's mcpServers env block, or shell)
 *   2. ~/.everme/desktop.env (0600 file written by the install wizard)
 *   3. compiled defaults
 *
 * Auth shape: this plugin runs in emk mode by default — users paste their
 * account-level `emk_*` API key in the install wizard and it becomes the
 * Bearer token. EVERME_AGENT_ID is not minted per-machine in this flow, so
 * we plant a stable placeholder ("desktop-mcp") that the backend logs as
 * the User-Agent agentId. The token is what authenticates.
 *
 * If a user has already provisioned a per-agent `evt_*` (via evercli) they
 * can still set EVERME_AGENT_TOKEN + EVERME_AGENT_ID — those take precedence.
 */

import { existsSync, readFileSync } from "node:fs";
import { evermeEnvPath } from "./paths.js";

const PLACEHOLDER_AGENT_ID = "desktop-mcp";

let loaded = false;

/**
 * Load ~/.everme/desktop.env into process.env (only for keys not already
 * set in the environment — host config env blocks win over the file so
 * users can override on a per-host basis without rewriting the env file).
 *
 * Then apply emk → AGENT_TOKEN normalization so the SDK's resolveConfig
 * can produce a usable bearer header without the caller having to know
 * about the placeholder agent ID.
 *
 * Idempotent.
 */
export function loadDesktopEnv() {
  if (loaded) return;
  loaded = true;

  const path = process.env.EVERME_DESKTOP_ENV_PATH || evermeEnvPath();
  if (existsSync(path)) {
    try {
      const raw = readFileSync(path, "utf8");
      for (const line of raw.split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq < 1) continue;
        const k = t.slice(0, eq).trim();
        let v = t.slice(eq + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (!process.env[k]) process.env[k] = v;
      }
    } catch {
      // unreadable file is not fatal — fall through to env-only mode
    }
  }

  // emk-only callers don't have an evt; map EVERME_API_KEY into the
  // Bearer slot that the SDK / memory-mcp expects.
  if (!process.env.EVERME_AGENT_TOKEN && process.env.EVERME_API_KEY) {
    process.env.EVERME_AGENT_TOKEN = process.env.EVERME_API_KEY;
  }
  // ditto for the per-agent id; the backend accepts the placeholder for
  // emk-mode plugins (User-Agent only, not used for auth).
  if (!process.env.EVERME_AGENT_ID && process.env.EVERME_AGENT_TOKEN) {
    process.env.EVERME_AGENT_ID = PLACEHOLDER_AGENT_ID;
  }
}

/**
 * Test-only reset. Re-runs loadDesktopEnv on next call.
 */
export function _resetCache() {
  loaded = false;
}
