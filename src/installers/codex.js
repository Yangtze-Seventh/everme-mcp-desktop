/**
 * Codex installer: register the EverMe MCP server in ~/.codex/config.toml.
 *
 * Codex CLI / Desktop reads its MCP servers from a `[mcp_servers.<name>]`
 * table in TOML. Shape:
 *
 *   [mcp_servers.everme-memory]
 *   command = "npx"
 *   args = ["-y", "@everme/mcp-desktop"]
 *   env = { EVERME_API_KEY = "emk_..." }
 *
 * We do NOT depend on a TOML library — it would be the only non-stdlib
 * dep in this package and the surface we touch is tiny (one table, four
 * keys). Instead we replace exactly the `[mcp_servers.everme-memory]`
 * block in-place, preserving every other byte of the file. If the block
 * is missing we append it. If the file is missing we create one.
 *
 * This means we are NOT a general TOML editor — only safe because the
 * Codex config is line-oriented and our block has a stable boundary
 * (the next `[...]` header or EOF).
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
const BLOCK_HEADER = `[mcp_servers.${SERVER_KEY}]`;

/**
 * Render the env table inline. TOML inline-table form is
 *   { KEY = "value", OTHER = "value" }
 * Empty env → omit the `env =` line entirely (cleaner config).
 */
function renderEnv(env) {
  const keys = Object.keys(env || {});
  if (!keys.length) return "";
  const inner = keys
    .map((k) => `${k} = ${JSON.stringify(String(env[k]))}`)
    .join(", ");
  return `env = { ${inner} }\n`;
}

/**
 * Build the full block text for our server.
 */
function renderBlock({ env }) {
  return (
    `${BLOCK_HEADER}\n` +
    `command = "npx"\n` +
    `args = ["-y", "@everme/mcp-desktop"]\n` +
    renderEnv(env)
  );
}

/**
 * Locate our existing block in the TOML source. Returns
 *   { start, end }   half-open byte offsets covering the block + trailing blank,
 *   null             if not present.
 *
 * "Block" runs from the `[mcp_servers.everme-memory]` line until the next
 * `[`-prefixed header line or EOF (TOML table boundary).
 */
function findBlock(src) {
  const lines = src.split("\n");
  let blockStartLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (blockStartLine === -1) {
      if (line.trim() === BLOCK_HEADER) blockStartLine = i;
    } else if (line.startsWith("[")) {
      return {
        start: offsetOfLine(lines, blockStartLine),
        end: offsetOfLine(lines, i),
      };
    }
  }
  if (blockStartLine === -1) return null;
  return { start: offsetOfLine(lines, blockStartLine), end: src.length };
}

function offsetOfLine(lines, idx) {
  let off = 0;
  for (let i = 0; i < idx; i++) off += lines[i].length + 1;
  return off;
}

/**
 * Register the EverMe MCP server in the Codex config.
 *
 *   path  absolute file path (from paths.codexConfigPath())
 *   env   object of env vars to inline into the block; pass {} to keep
 *         secrets out of the file (loaded from ~/.everme/desktop.env instead).
 *
 * Returns { written: <block text>, previous: <old block text or null> }.
 */
export function installCodex({ path, env = {} } = {}) {
  if (!path) throw new Error("installCodex: path required");

  let src = "";
  if (existsSync(path)) {
    src = readFileSync(path, "utf8");
  }

  const block = renderBlock({ env });
  let previous = null;
  let next;

  const found = findBlock(src);
  if (found) {
    previous = src.slice(found.start, found.end);
    next = src.slice(0, found.start) + block + src.slice(found.end);
  } else {
    // Append, separating from prior content with a blank line if needed.
    const sep = src.length && !src.endsWith("\n\n") ? (src.endsWith("\n") ? "\n" : "\n\n") : "";
    next = src + sep + block;
  }

  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, next, { mode: 0o644 });
  renameSync(tmp, path);

  return { written: block, previous };
}

export { SERVER_KEY };
