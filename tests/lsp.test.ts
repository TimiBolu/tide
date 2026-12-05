import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { TideLanguageServer } from "../src/lsp";

describe("Tide Language Server v1.3 (tide-lsp)", () => {
  test("publishes live diagnostics, inferred-var hover, doc comments, field hover, signature help, dot-completion, local go-to-def, and semantic tokens", () => {
    const out: any[] = [];
    const lsp = new TideLanguageServer((msg) => out.push(msg));

    // 1. Initialize
    lsp.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const initResp = out.find((m) => m.id === 1);
    expect(initResp.result.capabilities.hoverProvider).toBe(true);
    expect(initResp.result.capabilities.definitionProvider).toBe(true);
    expect(initResp.result.capabilities.signatureHelpProvider).toBeTruthy();
    expect(initResp.result.capabilities.semanticTokensProvider).toBeTruthy();

    // 2. Open valid document with doc comments, inferred vars, struct fields, enums, and arena
    const uri = "file:///tmp/lsp_rich.tide";
    const goodSrc = [
      "// Execution mode",
      "enum Mode { Fast, Safe }",
      "// Represents an authenticated user",
      "struct User { id: i32; name: string; }",
      "// Adds two integers together",
      "function add_pair(a: i32, b: i32): i32 {",
      "    return a + b;",
      "}",
      "// Returns the user's name",
      "function get_name(u: &User): string {",
      "    return u.name;",
      "}",
      "function main(): void {",
      "    let u = User { id: 1, name: \"Tide\" };",
      "    let label = get_name(&u);",
      "    let sum = add_pair(10, 20);",
      "    arena scratch(4096) {",
      "        var nums = alloc(scratch, i32, 4);",
      "        println(label, sum, nums.len);",
      "    }",
      "}",
    ].join("\n");

    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, text: goodSrc } },
    });

    const diagMsg = out.filter((m) => m.method === "textDocument/publishDiagnostics").pop();
    expect(diagMsg.params.diagnostics).toEqual([]);

    // 3. Hover over function with doc comment (`add_pair` on line 15)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 15, character: 16 } },
    });
    const fnHover = out.find((m) => m.id === 2);
    expect(fnHover.result.contents.value).toContain("function add_pair(a: i32, b: i32): i32");
    expect(fnHover.result.contents.value).toContain("Adds two integers together");

    // 4. Hover over inferred local variable (`label` on line 18 -> `let label: string`)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 18, character: 18 } },
    });
    const varHover = out.find((m) => m.id === 3);
    expect(varHover.result.contents.value).toContain("let label: string");
    expect(varHover.result.contents.value).toContain("Immutable binding");

    // 5. Hover over struct field (`name` in `u.name` on line 10)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 10, character: 14 } },
    });
    const fieldHover = out.find((m) => m.id === 4);
    expect(fieldHover.result.contents.value).toContain("(field) User.name: string");

    // 6. Hover over parameter (`u` on line 10)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 10, character: 11 } },
    });
    const paramHover = out.find((m) => m.id === 5);
    expect(paramHover.result.contents.value).toContain("(parameter) u: &User");

    // 7. Hover over arena (`scratch` on line 17)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "textDocument/hover",
      params: { textDocument: { uri }, position: { line: 17, character: 27 } },
    });
    const arenaHover = out.find((m) => m.id === 6);
    expect(arenaHover.result.contents.value).toContain("(arena) scratch: Arena (4096 bytes)");

    // 8. Signature help on `add_pair(10, 20)` at 2nd arg (line 15, col 28)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "textDocument/signatureHelp",
      params: { textDocument: { uri }, position: { line: 15, character: 28 } },
    });
    const sigHelp = out.find((m) => m.id === 7);
    expect(sigHelp.result.activeParameter).toBe(1);
    expect(sigHelp.result.signatures[0].label).toContain("add_pair(a: i32, b: i32): i32");
    expect(sigHelp.result.signatures[0].documentation.value).toContain("Adds two integers together");

    // 9. Go-to-definition on local variable (`label` on line 18 -> line 14)
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 8,
      method: "textDocument/definition",
      params: { textDocument: { uri }, position: { line: 18, character: 18 } },
    });
    const localDef = out.find((m) => m.id === 8);
    expect(localDef.result.uri).toBe(uri);
    expect(localDef.result.range.start.line).toBe(14);

    // 10. Dot-completion on `u.` (struct fields)
    const dotSrc = goodSrc.replace("return u.name;", "return u.;");
    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri }, contentChanges: [{ text: dotSrc }] },
    });
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 9,
      method: "textDocument/completion",
      params: { textDocument: { uri }, position: { line: 10, character: 13 } },
    });
    const dotComp = out.find((m) => m.id === 9);
    expect(dotComp.result.map((c: any) => c.label)).toEqual(["id", "name"]);

    // 11. Semantic tokens & document formatting
    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri }, contentChanges: [{ text: goodSrc }] },
    });
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "textDocument/semanticTokens/full",
      params: { textDocument: { uri } },
    });
    const semToks = out.find((m) => m.id === 10);
    expect(semToks.result.data.length).toBeGreaterThan(50);
    expect(semToks.result.data.length % 5).toBe(0);

    lsp.handleMessage({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: { textDocument: { uri }, contentChanges: [{ text: "function main(): void {\nlet a = 1;\n}\n" }] },
    });
    lsp.handleMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "textDocument/formatting",
      params: { textDocument: { uri } },
    });
    const fmtResp = out.find((m) => m.id === 11);
    expect(fmtResp.result[0].newText).toBe("function main(): void {\n    let a = 1;\n}\n");

    // 12. Live error diagnostics (INV-2 mutation of `let`)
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
    expect(response.result.serverInfo.version).toBe("1.3.0");
  });
});
