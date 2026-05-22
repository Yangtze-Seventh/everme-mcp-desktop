// Copyright 2026 Evermind AI
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  installClaudeDesktop,
  SERVER_KEY as CLAUDE_KEY,
} from "../src/installers/claude-desktop.js";
import { installCodex } from "../src/installers/codex.js";

function tmpFile(name) {
  const dir = mkdtempSync(join(tmpdir(), "everme-mcp-desktop-"));
  return join(dir, name);
}

// ---- Claude Desktop --------------------------------------------------

test("claude-desktop: writes config from scratch when file missing", () => {
  const path = tmpFile("claude_desktop_config.json");
  const { written, previous } = installClaudeDesktop({ path });
  assert.equal(previous, null);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(doc.mcpServers[CLAUDE_KEY], written);
  assert.equal(written.command, "npx");
  assert.deepEqual(written.args, ["-y", "@everme/mcp-desktop"]);
  assert.deepEqual(written.env, {});
});

test("claude-desktop: preserves unrelated mcpServers", () => {
  const path = tmpFile("claude_desktop_config.json");
  writeFileSync(
    path,
    JSON.stringify(
      {
        mcpServers: {
          "another-tool": { command: "echo", args: ["hi"] },
        },
        unrelated: 42,
      },
      null,
      2,
    ),
  );
  installClaudeDesktop({ path });
  const doc = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(doc.unrelated, 42);
  assert.equal(doc.mcpServers["another-tool"].command, "echo");
  assert.equal(doc.mcpServers[CLAUDE_KEY].command, "npx");
});

test("claude-desktop: returns previous block on re-install", () => {
  const path = tmpFile("claude_desktop_config.json");
  installClaudeDesktop({ path, env: { EVERME_API_BASE: "https://old.example" } });
  const { previous } = installClaudeDesktop({ path, env: {} });
  assert.ok(previous);
  assert.deepEqual(previous.env, { EVERME_API_BASE: "https://old.example" });
});

test("claude-desktop: rejects existing non-JSON file rather than clobbering it", () => {
  const path = tmpFile("claude_desktop_config.json");
  writeFileSync(path, "not json {{");
  assert.throws(() => installClaudeDesktop({ path }), /not valid JSON/);
});

// ---- Codex -----------------------------------------------------------

test("codex: creates config when missing", () => {
  const path = tmpFile("config.toml");
  const { previous } = installCodex({ path, env: {} });
  assert.equal(previous, null);
  const src = readFileSync(path, "utf8");
  assert.match(src, /\[mcp_servers\.everme-memory\]/);
  assert.match(src, /command = "npx"/);
  assert.match(src, /args = \["-y", "@everme\/mcp-desktop"\]/);
});

test("codex: replaces existing block in-place, preserves other sections", () => {
  const path = tmpFile("config.toml");
  const original =
    `[meta]\nname = "user"\n\n` +
    `[mcp_servers.everme-memory]\ncommand = "old"\nargs = ["x"]\n\n` +
    `[mcp_servers.other-tool]\ncommand = "echo"\n`;
  writeFileSync(path, original);

  installCodex({ path, env: { EVERME_API_BASE: "https://e.example" } });
  const src = readFileSync(path, "utf8");

  assert.match(src, /\[meta\][\s\S]*name = "user"/);
  assert.match(src, /\[mcp_servers\.other-tool\][\s\S]*command = "echo"/);
  assert.doesNotMatch(src, /command = "old"/);
  assert.match(src, /env = \{ EVERME_API_BASE = "https:\/\/e\.example" \}/);
});

test("codex: appends block when file exists without one", () => {
  const path = tmpFile("config.toml");
  writeFileSync(path, `[meta]\nname = "user"\n`);
  installCodex({ path, env: {} });
  const src = readFileSync(path, "utf8");
  assert.match(src, /\[meta\][\s\S]*\[mcp_servers\.everme-memory\]/);
});
