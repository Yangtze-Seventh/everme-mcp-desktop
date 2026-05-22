#!/usr/bin/env node
// Copyright 2026 Evermind AI
// SPDX-License-Identifier: Apache-2.0

/**
 * Install wizard for `@everme/mcp-desktop`.
 *
 * What it does:
 *   1. Prompts for the user's account API key (emk_*) unless one is
 *      already on disk or in the environment.
 *   2. Writes ~/.everme/desktop.env (mode 0600) with EVERME_API_KEY (and
 *      optionally EVERME_API_BASE) — same convention as the Claude Code
 *      plugin so secrets never land in the host's JSON/TOML config (those
 *      files are 0644 and frequently shared via dotfiles).
 *   3. Registers an mcpServers entry in each detected host:
 *        - Claude Desktop  → claude_desktop_config.json
 *        - Codex           → ~/.codex/config.toml
 *      The entry's `env` block is intentionally empty: the MCP server
 *      reads credentials from ~/.everme/desktop.env at boot.
 *   4. Tells the user to restart Claude Desktop / Codex so the new
 *      mcpServers entry takes effect.
 *
 * Flags:
 *   --host=claude-desktop|codex|all   limit which host(s) to register in (default: all)
 *   --no-prompt                       skip emk prompt; require key in env/file
 *   --api-base=<url>                  override EVERME_API_BASE (self-hosted EverMe)
 *   --print-only                      render the changes that would be made; don't write
 *
 * OAuth note: a proper "log in via browser" handshake is a v2 item — it
 * needs a backend OAuth endpoint we don't ship yet. The current flow
 * pastes a token; the surface here is structured so a future
 * `runOAuthFlow()` can replace promptForKey() without touching the
 * installer plumbing.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import {
  claudeDesktopConfigPath,
  codexConfigPath,
  evermeEnvPath,
} from "../src/paths.js";
import { installClaudeDesktop } from "../src/installers/claude-desktop.js";
import { installCodex } from "../src/installers/codex.js";

// ----- arg parsing ----------------------------------------------------

function parseArgs(argv) {
  const out = { host: "all", prompt: true, apiBase: null, printOnly: false };
  for (const a of argv.slice(2)) {
    if (a === "--no-prompt") out.prompt = false;
    else if (a === "--print-only") out.printOnly = true;
    else if (a.startsWith("--host=")) out.host = a.slice("--host=".length);
    else if (a.startsWith("--api-base=")) out.apiBase = a.slice("--api-base=".length);
    else if (a === "--help" || a === "-h") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`unknown arg: ${a}`);
      printHelp();
      process.exit(2);
    }
  }
  if (!["claude-desktop", "codex", "all"].includes(out.host)) {
    console.error(`--host must be one of: claude-desktop, codex, all`);
    process.exit(2);
  }
  return out;
}

function printHelp() {
  console.log(
    `\nUsage: everme-mcp-desktop-install [options]\n\n` +
      `Options:\n` +
      `  --host=<name>          Which host to install into (claude-desktop, codex, all). Default: all.\n` +
      `  --no-prompt            Skip the emk prompt (key must already be in env/file).\n` +
      `  --api-base=<url>       Override EVERME_API_BASE for self-hosted EverMe.\n` +
      `  --print-only           Show what would change; don't write any files.\n` +
      `  -h, --help             Print this help.\n`,
  );
}

// ----- credential plumbing -------------------------------------------

async function promptForKey() {
  const rl = createInterface({ input, output });
  try {
    output.write(
      `\nPaste your EverMe account API key (starts with emk_, from https://everme.evermind.ai):\n` +
        `> `,
    );
    const answer = (await rl.question("")).trim();
    return answer;
  } finally {
    rl.close();
  }
}

function writeDesktopEnv({ apiKey, apiBase, path }) {
  const lines = [
    `# Managed by @everme/mcp-desktop install wizard — do not edit by hand.`,
    `# Re-run \`everme-mcp-desktop-install\` to refresh, or remove this file to disable the plugin.`,
  ];
  if (apiBase) lines.push(`EVERME_API_BASE=${apiBase}`);
  lines.push(`EVERME_API_KEY=${apiKey}`);
  const body = lines.join("\n") + "\n";

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
}

/**
 * Resolve the api key the wizard will write. Priority:
 *   1. process.env.EVERME_API_KEY
 *   2. an existing line in ~/.everme/desktop.env
 *   3. interactive prompt (unless --no-prompt)
 */
async function resolveApiKey({ envPath, prompt }) {
  if (process.env.EVERME_API_KEY) {
    return { key: process.env.EVERME_API_KEY, source: "env" };
  }
  if (existsSync(envPath)) {
    const raw = readFileSync(envPath, "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*EVERME_API_KEY\s*=\s*(.+?)\s*$/);
      if (m) {
        let v = m[1];
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (v) return { key: v, source: "existing-env-file" };
      }
    }
  }
  if (!prompt) return { key: null, source: "missing" };
  const key = await promptForKey();
  return { key, source: "prompt" };
}

// ----- host registration ---------------------------------------------

const HOSTS = [
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    path: claudeDesktopConfigPath,
    register: (path) => installClaudeDesktop({ path, env: {} }),
    restartHint: "Restart Claude Desktop (quit and reopen) for the change to take effect.",
  },
  {
    id: "codex",
    label: "Codex",
    path: codexConfigPath,
    register: (path) => installCodex({ path, env: {} }),
    restartHint: "Restart Codex / re-launch the Codex CLI so it re-reads ~/.codex/config.toml.",
  },
];

function pickHosts(selector) {
  if (selector === "all") return HOSTS;
  return HOSTS.filter((h) => h.id === selector);
}

// ----- main -----------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv);
  const envPath = evermeEnvPath();

  console.log(`\nEverMe MCP plugin installer (desktop)`);
  console.log(`──────────────────────────────────────`);
  console.log(`Hosts: ${pickHosts(args.host).map((h) => h.label).join(", ")}`);
  console.log(`Credentials file: ${envPath}`);
  if (args.apiBase) console.log(`API base override: ${args.apiBase}`);

  const { key, source } = await resolveApiKey({ envPath, prompt: args.prompt });
  if (!key) {
    console.error(
      `\nNo EVERME_API_KEY found. Set EVERME_API_KEY in your shell, run without ` +
        `--no-prompt, or pre-populate ${envPath}.`,
    );
    process.exit(1);
  }
  if (!key.startsWith("emk_")) {
    console.error(
      `\nThe provided key does not look like an emk_ token (got prefix ` +
        `"${key.slice(0, 4)}…"). Aborting — paste the value from your EverMe Web UI.`,
    );
    process.exit(1);
  }
  console.log(`✓ API key resolved (source: ${source})`);

  if (args.printOnly) {
    console.log(`\n[print-only] Would write ${envPath} with mode 0600.`);
  } else if (source !== "existing-env-file") {
    writeDesktopEnv({ apiKey: key, apiBase: args.apiBase, path: envPath });
    console.log(`✓ Wrote ${envPath} (mode 0600)`);
  } else {
    console.log(`✓ Reusing existing ${envPath}`);
  }

  const targets = pickHosts(args.host);
  for (const host of targets) {
    const path = host.path();
    try {
      if (args.printOnly) {
        console.log(`\n[print-only] ${host.label} → ${path}`);
        console.log(`             Would register mcpServers.everme-memory (npx @everme/mcp-desktop).`);
        continue;
      }
      const { previous } = host.register(path);
      console.log(`\n✓ ${host.label} (${path})`);
      console.log(`  ${previous ? "Updated" : "Added"} mcpServers.everme-memory.`);
      console.log(`  ${host.restartHint}`);
    } catch (err) {
      console.error(`\n✗ ${host.label}: ${err.message}`);
    }
  }

  console.log(`\nDone. Test in your host with: "search my memory for foo".`);
  if (!homedir()) {
    // Defensive — pkg-style binaries occasionally drop $HOME.
    console.error(`(warning: $HOME unset — credential file path may be wrong)`);
  }
}

main().catch((err) => {
  console.error(`\ninstaller failed: ${err?.message || err}`);
  process.exit(1);
});
