import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { compileTideFile, formatDiagnostic, formatTideSource, interpretProgram } from "./index";
import { startLspServer } from "./lsp";

const VERSION = "1.2.0";
const TIDE_RUNTIME_DIR = path.resolve(import.meta.dir, "../runtime");
const ODIN_COLLECTION_FLAG = `-collection:tide="${TIDE_RUNTIME_DIR}"`;

function resolveOdinBin(): string | undefined {
  const candidates = [
    "odin",
    path.join(process.env.HOME ?? "", ".local/bin/odin"),
  ];
  for (const bin of candidates) {
    try {
      execSync(`"${bin}" version`, { stdio: "pipe" });
      return bin;
    } catch {
      // try next
    }
  }
  return undefined;
}

function usage(exitCode = 1): never {
  const out = exitCode === 0 ? console.log : console.error;
  out(`Tide Compiler v${VERSION} — Compile-time memory-safe systems language targeting Odin

Usage:
  tide build <file.tide> [-o <binary>]    Compile to native binary via Odin
  tide run   <file.tide>                  Verify & run in reference interpreter
  tide check <file.tide>                  Verify safety invariants & run 'odin check'
  tide emit  <file.tide> [-o <out.odin>]  Emit generated Odin source
  tide fmt   <file.tide> [--write]        Format Tide source code
  tide lsp                                Start Tide Language Server (JSON-RPC / stdio)
  tide --version | --help

Legacy flags (also supported):
  tide <file.tide> [--build] [--check] [--run] [-o <out>]`);
  process.exit(exitCode);
}

const args = process.argv.slice(2);
if (args.length === 0) usage(1);

if (args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
  usage(0);
}
if (args[0] === "--version" || args[0] === "-v" || args[0] === "version") {
  console.log(`tide ${VERSION}`);
  process.exit(0);
}
if (args[0] === "lsp") {
  startLspServer();
} else if (args[0] === "fmt") {
  const fmtTarget = args[1];
  const writeInPlace = args.includes("--write") || args.includes("-w");
  if (!fmtTarget) usage(1);
  const raw = fs.readFileSync(fmtTarget, "utf8");
  try {
    const formatted = formatTideSource(raw);
    if (writeInPlace) {
      fs.writeFileSync(fmtTarget, formatted, "utf8");
      console.log(`Formatted ${fmtTarget}`);
    } else {
      process.stdout.write(formatted);
    }
  } catch (err: any) {
    console.error(formatDiagnostic(err, raw, fmtTarget));
    process.exit(1);
  }
} else {

let inputPath: string | undefined;
let outputPath: string | undefined;
let runOdinCheck = false;
let runOdinBuild = false;
let runInterpreter = false;
let startIdx = 0;

// Support clean subcommands: build | run | check | emit
const sub = args[0];
if (sub === "build") {
  runOdinBuild = true;
  startIdx = 1;
} else if (sub === "run") {
  runInterpreter = true;
  startIdx = 1;
} else if (sub === "check") {
  runOdinCheck = true;
  startIdx = 1;
} else if (sub === "emit") {
  startIdx = 1;
}

for (let i = startIdx; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "-o") {
    outputPath = args[++i];
    if (!outputPath) usage(1);
  } else if (arg === "--check") {
    runOdinCheck = true;
  } else if (arg === "--build") {
    runOdinBuild = true;
  } else if (arg === "--run") {
    runInterpreter = true;
  } else if (arg.startsWith("-")) {
    console.error(`Unknown flag: ${arg}`);
    usage(1);
  } else if (!inputPath) {
    inputPath = arg;
  } else {
    usage(1);
  }
}

if (!inputPath) usage(1);

try {
  const { ast, odin } = compileTideFile(inputPath);

  if (runOdinBuild) {
    const odinBin = resolveOdinBin();
    if (!odinBin) {
      console.error("odin build: FAIL ('odin' binary not found in PATH or ~/.local/bin/odin)");
      process.exit(1);
    }
    const baseName = path.basename(inputPath, path.extname(inputPath));
    const binOut = path.resolve(outputPath ?? `./${baseName}`);
    const tmpOdin = `/tmp/tide_build_${baseName}.odin`;
    fs.mkdirSync(path.dirname(binOut), { recursive: true });
    fs.writeFileSync(tmpOdin, odin, "utf8");
    try {
      execSync(`"${odinBin}" build "${tmpOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${binOut}"`, {
        stdio: "pipe",
      });
      console.log(`Built native binary: ${binOut}`);
    } catch (err: any) {
      console.error("odin build: FAIL\n" + (err?.stderr?.toString() ?? String(err)));
      process.exit(1);
    }
  } else if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(outputPath, odin, "utf8");
    console.log(`Compiled ${inputPath} -> ${outputPath}`);
  } else if (!runOdinCheck && !runInterpreter) {
    process.stdout.write(odin);
  }

  if (runOdinCheck) {
    const odinBin = resolveOdinBin();
    if (!odinBin) {
      console.warn("odin check: SKIP ('odin' binary not found)");
    } else {
      const checkFile = !runOdinBuild && outputPath ? outputPath : "/tmp/tide_check_out.odin";
      if (checkFile !== outputPath) fs.writeFileSync(checkFile, odin, "utf8");
      try {
        execSync(`"${odinBin}" check "${checkFile}" -file ${ODIN_COLLECTION_FLAG}`, { stdio: "pipe" });
        console.log("odin check: PASS");
      } catch (err: any) {
        console.error("odin check: FAIL\n" + (err?.stderr?.toString() ?? String(err)));
        process.exit(1);
      }
    }
  }

  if (runInterpreter) {
    const res = interpretProgram(ast);
    if (res.stdout.length > 0) {
      process.stdout.write(res.stdout);
    }
    if (typeof res.exitValue === "number" && res.exitValue !== 0) {
      process.exit(res.exitValue);
    }
  }
} catch (err: any) {
  const src = inputPath && fs.existsSync(inputPath) ? fs.readFileSync(inputPath, "utf8") : undefined;
  console.error(formatDiagnostic(err, src, inputPath));
  process.exit(1);
}
}
