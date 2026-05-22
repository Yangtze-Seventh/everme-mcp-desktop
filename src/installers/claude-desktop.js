/**
 * Claude Desktop installer: merge an "everme-memory" entry into the user's
 * claude_desktop_config.json without clobbering other MCP servers.
 *
 * Contract: the host (Claude Desktop) re-reads this file at startup and
 * spawns each configured server. We register ourselves as:
 *
 *   {
 *     "command": "npx",
 *     "args": ["-y", "@everme/mcp-desktop"],
 *     "env": { ...credentials }
 *   }
 *
 * Credentials live in `env` rather than ~/.everme/desktop.env when the user
 * is OK with that — but the install wizard's default is to put a 0600 file
 * on disk and leave `env: {}` here, so the json (typically 0644) never
 * carries the secret. Both shapes are supported.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const SERVER_KEY = "everme-memory";

/**
 * Register the EverMe MCP server in claude_desktop_config.json.
 *
 *   path         absolute file path (from paths.claudeDesktopConfigPath())
 *   env          object of env vars to write under mcpServers.everme-memory.env;
 *                pass {} to keep the section clean (recommended — secrets live
 *                in ~/.everme/desktop.env, loaded by our config.js at boot).
 *
 * Returns { written, previous } so the caller can render a diff to the user.
 */
export function installClaudeDesktop({ path, env = {} } = {}) {
  if (!path) throw new Error("installClaudeDesktop: path required");

  let doc = {};
  let previous = null;
  if (existsSync(path)) {
    const raw = readFileSync(path, "utf8");
    try {
      doc = raw.trim() ? JSON.parse(raw) : {};
    } catch (err) {
      throw new Error(
        `Refusing to overwrite ${path}: existing file is not valid JSON. ` +
          `Fix or delete it, then re-run install. (${err.message})`,
      );
    }
    if (doc?.mcpServers?.[SERVER_KEY]) {
      previous = doc.mcpServers[SERVER_KEY];
    }
  }

  if (!doc.mcpServers || typeof doc.mcpServers !== "object") {
    doc.mcpServers = {};
  }

  doc.mcpServers[SERVER_KEY] = {
    command: "npx",
    args: ["-y", "@everme/mcp-desktop"],
    env,
  };

  mkdirSync(dirname(path), { recursive: true });
  // Atomic-ish write via tmp + rename: renameSync is atomic on the same
  // filesystem (same dir), so an interrupted install can never leave the
  // host with a half-written JSON that breaks every other MCP server.
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o644 });
  renameSync(tmp, path);

  return { written: doc.mcpServers[SERVER_KEY], previous };
}

export { SERVER_KEY };
