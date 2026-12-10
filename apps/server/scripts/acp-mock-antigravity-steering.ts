// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

const sessionId = "mock-antigravity-session";
const toolCallId = "foreground-before-steer";
const configOptions = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "gemini-test-low",
    options: [{ value: "gemini-test-low", name: "Gemini Test" }],
  },
];

function send(packet: object) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...packet })}\n`);
}

function update(update: object) {
  send({ method: "session/update", params: { sessionId, update } });
}

let firstPromptId: string | number | undefined;
for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as { method: string; id?: string | number };
  const logPath = process.env.T3_ACP_REQUEST_LOG_PATH;
  if (logPath !== undefined) NodeFS.appendFileSync(logPath, `${line}\n`);
  const { id, method } = request;
  if (id === undefined) continue;

  if (method === "initialize") {
    // Shipped Antigravity uses the v1 wire shape with protocolVersion 2.
    send({
      id,
      result: {
        protocolVersion: 2,
        agentInfo: { name: "antigravity", version: "1.5.2" },
        agentCapabilities: {},
      },
    });
  } else if (method === "session/new") {
    send({ id, result: { sessionId, configOptions } });
  } else if (method === "session/set_config_option") {
    send({ id, result: { configOptions } });
  } else if (method === "session/prompt") {
    if (firstPromptId === undefined) {
      firstPromptId = id;
      update({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "Running run_command",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "printf original-work" },
      });
      continue;
    }
    send({ id: firstPromptId, result: { stopReason: "end_turn" } });
    update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: "original-work",
    });
    update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Steered response" },
    });
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, result: {} });
  }
}
