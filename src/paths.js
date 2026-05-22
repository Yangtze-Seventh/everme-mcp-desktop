/**
 * Resolve per-host config-file locations for desktop AI apps that speak MCP.
 *
 * Each entry returns the absolute path to the file that we'll mutate during
 * install (Claude Desktop = JSON, Codex = TOML). Paths are platform-aware.
 *
 *   Claude Desktop
 *     macOS    ~/Library/Application Support/Claude/claude_desktop_config.json
 *     Windows  %APPDATA%\Claude\claude_desktop_config.json
 *     Linux    $XDG_CONFIG_HOME/Claude/claude_desktop_config.json
 *              (fallback: ~/.config/Claude/claude_desktop_config.json)
 *
 *   Codex (OpenAI Codex CLI / Desktop)
 *     All OS   ~/.codex/config.toml
 */

import { homedir } from "node:os";
import { join } from "node:path";

export function claudeDesktopConfigPath() {
  const home = homedir();
  if (process.platform === "darwin") {
    return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    const appdata = process.env.APPDATA || join(home, "AppData", "Roaming");
    return join(appdata, "Claude", "claude_desktop_config.json");
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
  return join(xdg, "Claude", "claude_desktop_config.json");
}

export function codexConfigPath() {
  return join(homedir(), ".codex", "config.toml");
}

export function evermeEnvPath() {
  return join(homedir(), ".everme", "desktop.env");
}
