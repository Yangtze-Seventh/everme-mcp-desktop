/**
 * MCP server — exposes EverMe memory operations as MCP tools so any
 * MCP-speaking host (Claude Code, Cursor, etc.) can call them.
 *
 * Tools:
 *   mem_search           — full-text + vector hybrid query
 *   mem_context          — server-assembled context block for a prompt
 *   mem_save_turn        — realtime write to /mem/agent-memory
 *
 * Build separately from bin/mcp-server.js so this file can be unit-tested
 * without binding stdio.
 */

import { createRequire } from "node:module";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

// Derive serverInfo.version from package.json so a release bump in
// bump.sh flows through to what we advertise on the MCP wire. The
// previous hard-coded "0.1.0" drifted from package.json on every
// publish.
const { version: PKG_VERSION } = createRequire(import.meta.url)("../package.json");

import {
  resolveConfig,
  assertConfigUsable,
  createClient,
  redactError,
  saveAgentMemory,
  searchMemory,
  getContext,
  AGENT_MEMORY_ROLES,
} from "@everme/agent-sdk";

/**
 * Build the MCP server. Returns the Server instance ready to connect to
 * a transport (the bin/ entry point pairs it with a StdioServerTransport).
 */
export function createMcpServer({ logger } = {}) {
  const log = logger || { info() {}, warn() {} };
  const cfg = resolveConfig({});
  assertConfigUsable(cfg);

  const client = createClient(cfg, log);

  const server = new Server(
    { name: "everme-memory-mcp", version: PKG_VERSION },
    { capabilities: { tools: {} } },
  );

  // ---- Tool catalogue ------------------------------------------------

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "mem_search",
        description:
          "Search EverMe memory for entries relevant to a free-text query. " +
          "Returns the top-K matching entries (episodic, profile, agent_memory).",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Free-text query" },
            topK: { type: "integer", description: "Max entries to return", default: 5 },
          },
          required: ["query"],
        },
      },
      {
        name: "mem_context",
        description:
          "Fetch a pre-rendered memory context block for a query. Use this " +
          "when you want a single string ready to splice into a system prompt.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string" },
            topK: { type: "integer", default: 5 },
          },
          required: ["query"],
        },
      },
      {
        name: "mem_save_turn",
        description:
          "Persist a conversation trajectory in realtime via /mem/agent-memory. " +
          "Does not create /mem/sources. Use sessionKey as conversationId.\n\n" +
          "Two input forms:\n" +
          "  1. Single message — pass role + text (legacy); for assistant " +
          "messages that invoked tools, ALSO pass toolCalls so the tool round-" +
          "trip is preserved; for tool messages, pass toolCallId.\n" +
          "  2. Trajectory — pass messages: [{role, content, timestamp, " +
          "toolCalls?, toolCallId?}]. Use this when recording an end-to-end " +
          "user → assistant{tool_use} → tool → assistant cycle in one call; " +
          "EverOS only extracts agent_case / agent_skill from trajectories " +
          "that carry the full tool round-trip, so single-message-per-call " +
          "patterns silently produce zero case/skill upstream.\n\n" +
          "By default writes are append-only (flush=false): the messages " +
          "become raw_messages immediately searchable via mem_search, but " +
          "episode / case / skill extraction is deferred. Pass flush=true on " +
          "session end or when extraction must run now.",
        inputSchema: {
          type: "object",
          properties: {
            // --- single-message form ---
            role: {
              type: "string",
              enum: [
                AGENT_MEMORY_ROLES.USER,
                AGENT_MEMORY_ROLES.ASSISTANT,
                AGENT_MEMORY_ROLES.TOOL,
              ],
              description: "Role for the single-message form. Ignored when messages[] is set.",
            },
            text: { type: "string", description: "Content for the single-message form. Ignored when messages[] is set." },
            timestamp: { type: "integer", description: "Unix milliseconds; defaults to now. Single-message form only." },
            toolCallId: { type: "string", description: "Required when role=tool. Single-message form only." },
            toolCalls: {
              type: "array",
              description:
                "Tool invocations made by an assistant message. Required when the " +
                "assistant called tools — without this the tool round-trip can never " +
                "be reconstructed downstream and EverOS will not produce agent_case / " +
                "agent_skill from the turn.",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  name: { type: "string" },
                  arguments: {
                    type: "string",
                    description: "JSON-encoded tool arguments (stringified, not an object).",
                  },
                },
                required: ["id", "name", "arguments"],
              },
            },

            // --- trajectory form ---
            messages: {
              type: "array",
              description:
                "Multi-message trajectory. Preferred for recording a complete " +
                "user → assistant{tool_use} → tool{tool_result} → assistant cycle.",
              items: {
                type: "object",
                properties: {
                  role: {
                    type: "string",
                    enum: [
                      AGENT_MEMORY_ROLES.USER,
                      AGENT_MEMORY_ROLES.ASSISTANT,
                      AGENT_MEMORY_ROLES.TOOL,
                    ],
                  },
                  content: {
                    description: "String text, or array of content items (text / image / doc).",
                  },
                  timestamp: { type: "integer" },
                  toolCallId: { type: "string", description: "Required when role=tool." },
                  toolCalls: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                        arguments: { type: "string" },
                      },
                      required: ["id", "name", "arguments"],
                    },
                  },
                },
                required: ["role"],
              },
            },

            sessionKey: { type: "string", description: "Session id; defaults to 'default'." },
            flush: {
              type: "boolean",
              default: true,
              description:
                "true (default) = trigger EverOS extraction into " +
                "episodic_memory / agent_case / agent_skill after writing; " +
                "false = append-only, messages are searchable as raw_messages " +
                "only and extraction is deferred until a later flush. The " +
                "default flipped from false to true because callers rarely " +
                "issued an explicit follow-up flush, leaving trajectories " +
                "permanently stuck as raw_messages with zero case/skill.",
            },
          },
        },
      },
    ],
  }));

  // ---- Tool dispatch -------------------------------------------------

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    const args = req.params.arguments || {};
    try {
      switch (name) {
        case "mem_search":
          return ok(
            await searchMemory(
              client,
              { query: args.query, topK: args.topK ?? cfg.topK },
              log,
            ),
          );

        case "mem_context": {
          // Body accepts only { forceRefresh? }; agent is bound from auth.
          const ctx = await getContext(client, args.query, {}, log);
          return ok(ctx);
        }

        case "mem_save_turn": {
          // Trajectory form takes precedence over single-message form
          // when both are supplied — explicit messages[] is always the
          // richer signal, and a host that builds both probably wants
          // the trajectory.
          let messages;
          if (Array.isArray(args.messages) && args.messages.length) {
            messages = args.messages.map((m) => normaliseMemMessage(m));
          } else {
            messages = [
              normaliseMemMessage({
                role: args.role || AGENT_MEMORY_ROLES.USER,
                content: args.text,
                timestamp: args.timestamp,
                toolCallId: args.toolCallId,
                toolCalls: args.toolCalls,
              }),
            ];
          }
          const res = await saveAgentMemory(
            client,
            {
              conversationId: args.sessionKey || "default",
              messages,
              // Default-true: only an EXPLICIT `flush: false` keeps writes
              // append-only. Matches the schema default above and the
              // historical-bug rationale (callers forget to follow up
              // with a flush, data sits as raw_message forever).
              flush: args.flush !== false,
            },
            log,
          );
          return ok({
            saved: !!res,
            status: res?.status || null,
            messageCount: res?.messageCount || 0,
            flushed: !!res?.flushed,
          });
        }

        default:
          return errResp(`unknown tool: ${name}`);
      }
    } catch (err) {
      // Always go through redactError. EvermeError already redacts in
      // its constructor, but callers can throw plain Error / TypeError
      // / fetch errors whose .message may carry presigned-URL signing
      // params, evt tokens, etc. The host LLM sees this text verbatim
      // — so the scrub MUST run here, not just in EvermeError.
      const safe = redactError(err?.message || String(err));
      log.warn?.(`[everme-mcp] tool ${name} failed: ${safe}`);
      return errResp(safe);
    }
  });

  async function dispose() {
    // No buffered runtime writes: mem_save_turn is synchronous.
  }

  return { server, cfg, dispose };
}

// normaliseMemMessage coerces an LLM-provided message into the SDK
// agent-memory shape. Accepts both legacy {role, text} and the
// canonical {role, content, toolCalls, toolCallId} forms so a host
// LLM can call either way without trial-and-error. content is left
// as-is (string OR array of content items) so the SDK's
// convertAssistant can re-flatten when needed.
function normaliseMemMessage(m) {
  const role = m?.role || AGENT_MEMORY_ROLES.USER;
  const out = {
    role,
    timestamp: Number(m?.timestamp) || Date.now(),
  };
  if (m?.content !== undefined) out.content = m.content;
  else if (m?.text !== undefined) out.content = String(m.text);
  if (Array.isArray(m?.toolCalls) && m.toolCalls.length) out.toolCalls = m.toolCalls;
  if (role === AGENT_MEMORY_ROLES.TOOL && (m?.toolCallId || m?.tool_call_id)) {
    out.toolCallId = String(m.toolCallId || m.tool_call_id);
  }
  return out;
}

function ok(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data ?? {}, null, 2) }],
  };
}

// errResp accepts pre-redacted text. Callers MUST run redactError on
// any non-EvermeError input before passing it in (the catch block
// above does this; if you add another caller, do the same).
function errResp(msg) {
  return {
    isError: true,
    content: [{ type: "text", text: `error: ${msg}` }],
  };
}

