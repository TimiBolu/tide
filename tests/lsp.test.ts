import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { TideLanguageServer } from "../src/lsp";

describe("Tide Language Server (tide-lsp)", () => {
  test("publishes live diagnostics, hover, go-to-definition, document symbols, and completions", () => {
    const out: any[] = [];
    const lsp = new TideLanguageServer((msg) => out.push(msg));

    // 1. Initialize
    lsp.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const initResp = out.find((m) => m.id === 1);
    expect(initResp.result.capabilities.hoverProvider).toBe(true);
    expect(initResp.result.capabilities.definitionProvider).toBe(true);
    expect(initResp.result.capabilities.documentSymbolProvider).toBe(true);

    // 2. Open valid document
    const uri = "file:///tmp/lsp_demo.tide";
    const goodSrc = [
      "struct User { id: i32; name: string; }",
      "function greet(u: &User): void {",
      "    println(u.name);",
      "}",
      "function main(): void {",
      "    let u = User { id: 1, name: \"Tide\" };",
      "    greet(&u);",
      "}",
    ].join("\n");

    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, text: goodSrc } },
    });

    const diagMsg = out.filter((m) => m.method === "textDocument/publishDiagnostics").pop();
    expect(diagMsg.params.diagnostics).toEqual([]);

    // 3. Hover over `greet` on line 6
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 6, character: 6 } },
    });
    const hoverResp = out.find((m) => m.id === 2);
    expect(hoverResp.result.contents.value).toContain("function greet(u: &User): void");

    // 4. Go-to-definition on `User` on line 5
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "textDocument/definition",
      params: { textDocument: { uri }, position: { line: 5, character: 14 } },
    });
    const defResp = out.find((m) => m.id === 3);
    expect(defResp.result.uri).toBe(uri);
    expect(defResp.result.range.start.line).toBe(0);

    // 5. Document symbols
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "textDocument/documentSymbol",
      params: { textDocument: { uri } },
    });
    const symResp = out.find((m) => m.id === 4);
    expect(symResp.result.map((s: any) => s.name)).toEqual(["User", "greet", "main"]);

    // 6. Autocomplete
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "textDocument/completion",
      params: { textDocument: { uri }, position: { line: 6, character: 4 } },
    });
    const compResp = out.find((m) => m.id === 5);
    const labels = compResp.result.map((c: any) => c.label);
    expect(labels).toContain("greet");
    expect(labels).toContain("User");
    expect(labels).toContain("json_parse");

    // 7. Live error diagnostics on edit (INV-2 mutation of `let`)
    const badSrc = "function main(): void {\n    let x = 10;\n    x = 20;\n}\n";
    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri }, contentChanges: [{ text: badSrc }] },
    });
    const errDiag = out.filter((m) => m.method === "textDocument/publishDiagnostics").pop();
    expect(errDiag.params.diagnostics.length).toBe(1);
    expect(errDiag.params.diagnostics[0].code).toBe("INV-2");
    expect(errDiag.params.diagnostics[0].range.start.line).toBe(2);
  });

  test("stdio JSON-RPC transport works end-to-end via ~/.local/bin/tide-lsp", async () => {
    const proc = spawn(`${process.env.HOME}/.local/bin/tide-lsp`, [], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const sendFrame = (obj: any) => {
      const body = JSON.stringify(obj);
      proc.stdin.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
    };

    const response = await new Promise<any>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error("Timed out waiting for tide-lsp response"));
      }, 5000);

      proc.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const idx = buf.indexOf("\r\n\r\n");
        if (idx !== -1) {
          const m = /Content-Length:\s*(\d+)/i.exec(buf.slice(0, idx));
          if (m) {
            const len = Number(m[1]);
            const body = buf.slice(idx + 4);
            if (Buffer.byteLength(body, "utf8") >= len) {
              clearTimeout(timer);
              resolve(JSON.parse(body.slice(0, len)));
            }
          }
        }
      });

      sendFrame({ jsonrpc: "2.0", id: 99, method: "initialize", params: {} });
    });

    proc.kill();
    expect(response.id).toBe(99);
    expect(response.result.serverInfo.name).toBe("tide-lsp");
  });
});
