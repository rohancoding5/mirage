import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { scan } from "../scan.js";
import { toConvention } from "../semantic.js";
import { withTempDir, writeTree } from "./test-utils.js";

function fakeClaude(payload: unknown, stopReason = "end_turn"): Promise<{ server: Server; url: string; requests: unknown[] }> {
  const requests: unknown[] = [];
  return new Promise((done) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: stopReason, stop_sequence: null,
          content: [{ type: "text", text: JSON.stringify(payload) }], usage: { input_tokens: 10, output_tokens: 10 },
        }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      done({ server, url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`, requests });
    });
  });
}

test("--semantic sends the rules, then mirage counts Claude's patterns itself", async () => {
  const rules = [{ file: "CLAUDE.md", line: 2, label: "use structlog, not logging", extensions: ["py"], follows: "structlog", breaks: "^import logging", breakWords: "import logging" }];
  const { server, url, requests } = await fakeClaude({ rules });
  try {
    await withTempDir(async (root) => {
      const mods: Record<string, string> = {};
      for (const name of ["a", "b", "c"]) mods[`svc/${name}.py`] = "import logging\n";
      await writeTree(root, { ...mods, "svc/d.py": "import structlog\n", "CLAUDE.md": "# Service\nLog with structlog.\nIf this disagrees with the code, follow the code.\n" });
      const result = await scan(root, { semantic: true, clientOptions: { apiKey: "test", baseURL: url } });
      const finding = result.findings.find((f) => f.line === 2);
      assert.equal(finding?.rule, "contradicted");
      assert.match(finding?.detail ?? "", /3 files import logging and 1 file doesn't/);
    });
    const sent = requests[0] as { model: string; fallbacks: string; messages: { content: string }[] };
    assert.equal(sent.model, "claude-opus-5-5");
    assert.equal(sent.fallbacks, "default");
    assert.match(sent.messages[0].content, /<file path="CLAUDE.md">/);
    assert.match(sent.messages[0].content, /py \(4\)/);
  } finally {
    server.close();
  }
});

test("--semantic reports a refusal as a note and keeps the other findings", async () => {
  const { server, url } = await fakeClaude({ rules: [] }, "refusal");
  try {
    await withTempDir(async (root) => {
      await writeTree(root, { "CLAUDE.md": "See `src/gone.ts`.\n", "src/here.ts": "" });
      const result = await scan(root, { semantic: true, clientOptions: { apiKey: "test", baseURL: url } });
      assert.match(result.notes.join(" "), /declined/);
      assert.ok(result.findings.some((f) => f.rule === "dead-path"));
    });
  } finally {
    server.close();
  }
});

test("toConvention turns a bad pattern into a note instead of crashing", () => {
  const note = toConvention({ file: "AGENTS.md", line: 4, label: "x", extensions: ["ts"], follows: null, breaks: "(", breakWords: "x" });
  assert.equal(typeof note, "string");
});
