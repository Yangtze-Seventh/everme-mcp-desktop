// Copyright 2026 Evermind AI
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadDesktopEnv, _resetCache } from "../src/config.js";

function tmpEnvFile(body) {
  const dir = mkdtempSync(join(tmpdir(), "everme-mcp-desktop-cfg-"));
  const p = join(dir, "desktop.env");
  writeFileSync(p, body);
  return p;
}

function clearEvermeEnv() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith("EVERME_")) delete process.env[k];
  }
}

test("loadDesktopEnv: hoists emk → AGENT_TOKEN and plants placeholder AGENT_ID", () => {
  clearEvermeEnv();
  _resetCache();
  const p = tmpEnvFile(`EVERME_API_KEY=emk_abc123\n`);
  process.env.EVERME_DESKTOP_ENV_PATH = p;

  loadDesktopEnv();

  assert.equal(process.env.EVERME_API_KEY, "emk_abc123");
  assert.equal(process.env.EVERME_AGENT_TOKEN, "emk_abc123");
  assert.equal(process.env.EVERME_AGENT_ID, "desktop-mcp");
});

test("loadDesktopEnv: existing AGENT_TOKEN/AGENT_ID win over emk fallback", () => {
  clearEvermeEnv();
  _resetCache();
  const p = tmpEnvFile(`EVERME_API_KEY=emk_abc123\n`);
  process.env.EVERME_DESKTOP_ENV_PATH = p;
  process.env.EVERME_AGENT_TOKEN = "evt_real";
  process.env.EVERME_AGENT_ID = "agt_real";

  loadDesktopEnv();

  assert.equal(process.env.EVERME_AGENT_TOKEN, "evt_real");
  assert.equal(process.env.EVERME_AGENT_ID, "agt_real");
});

test("loadDesktopEnv: process.env wins over file (host mcp env block override)", () => {
  clearEvermeEnv();
  _resetCache();
  const p = tmpEnvFile(`EVERME_API_BASE=https://from-file.example\n`);
  process.env.EVERME_DESKTOP_ENV_PATH = p;
  process.env.EVERME_API_BASE = "https://from-env.example";

  loadDesktopEnv();

  assert.equal(process.env.EVERME_API_BASE, "https://from-env.example");
});

test("loadDesktopEnv: missing file is not fatal", () => {
  clearEvermeEnv();
  _resetCache();
  process.env.EVERME_DESKTOP_ENV_PATH = "/nonexistent/path.env";
  // Should not throw, and should leave env clean.
  loadDesktopEnv();
  assert.equal(process.env.EVERME_AGENT_TOKEN, undefined);
});
