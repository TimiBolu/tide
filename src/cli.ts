import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import {
  addDependency,
  ALL_CAPABILITIES,
  auditProject,
  collectPackageOdinCollections,
  compileTideFile,
  emitOdin,
  findProjectRoot,
  formatDiagnostic,
  formatTideSource,
  initProject,
  installDependencies,
  interpretProgram,
  loadProgramFromFile,
  monomorphizeProgram,
  readManifest,
  runTideTestsFile,
  verifyProgram,
  type PackageCapability,
} from "./index";
import { startLspServer } from "./lsp";

const VERSION = "1.3.0";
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
  out(`Tide Compiler & Package Manager v${VERSION}

Usage:
  tide init  [name] [--lib]                    Scaffold a new Tide project (tide.json + src/)
  tide add   <spec> [--as name] [--allow ...]  Add package (pure by default; --allow io,net,os,ffi)
  tide install                                 Install & SHA-256 verify packages from tide.json
  tide audit                                   Audit dependency integrity & static capabilities
  tide build [file.tide] [-o <binary>] [--release] [--timings]  Compile to native binary via Odin
  tide run   [file.tide]                  Verify & run in reference interpreter
  tide test  [path]                       Run native \`test "..."\` blocks (*_test.tide)
  tide check [file.tide]                  Verify safety invariants & run 'odin check'
  tide emit  [file.tide] [-o <out.odin>]  Emit generated Odin source
  tide fmt   <file.tide> [--write]        Format Tide source code
  tide lsp                                Start Tide Language Server (JSON-RPC / stdio)
  tide --version | --help`);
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
} else if (args[0] === "init") {
  const isLib = args.includes("--lib");
  const nameArg = args.slice(1).find((a) => !a.startsWith("-"));
  try {
    initProject(process.cwd(), nameArg, isLib);
    console.log(`Initialized Tide ${isLib ? "library" : "project"} in ${process.cwd()}`);
  } catch (err: any) {
    console.error(err?.message ?? String(err));
    process.exit(1);
  }
} else if (args[0] === "add") {
  const spec = args[1];
  if (!spec || spec.startsWith("-")) usage(1);
  let alias: string | undefined;
  const asIdx = args.indexOf("--as");
  if (asIdx !== -1) alias = args[asIdx + 1];

  const allow: PackageCapability[] = [];
  const allowIdx = args.indexOf("--allow");
  if (allowIdx !== -1 && args[allowIdx + 1]) {
    for (const rawCap of args[allowIdx + 1]!.split(",")) {
      const c = rawCap.trim() as PackageCapability;
      if (!ALL_CAPABILITIES.includes(c)) {
        console.error(`[PKG] Unknown capability '${c}'. Valid: ${ALL_CAPABILITIES.join(", ")}`);
        process.exit(1);
      }
      allow.push(c);
    }
  }

  try {
    const root = findProjectRoot(process.cwd()) ?? process.cwd();
    const { name, lock } = addDependency(root, spec, alias, allow);
    const capStr = allow.length > 0 ? allow.join(",") : "pure";
    console.log(`Added '${name}' (${capStr}) [${lock.integrity.slice(0, 19)}]`);
  } catch (err: any) {
    console.error(err?.message ?? String(err));
    process.exit(1);
  }
} else if (args[0] === "audit") {
  try {
    const root = findProjectRoot(process.cwd());
    if (!root) {
      console.error("[PKG] No tide.json found in current or parent directories.");
      process.exit(1);
    }
    const rows = auditProject(root);
    if (rows.length === 0) {
      console.log("Tide Supply-Chain Audit: 0 dependencies (100% pure)");
      process.exit(0);
    }
    console.log(`Tide Supply-Chain Audit (${rows.length} package${rows.length === 1 ? "" : "s"}):`);
    console.log("PACKAGE".padEnd(18) + "INTEGRITY".padEnd(14) + "GRANTED".padEnd(14) + "USED".padEnd(14) + "STATUS");
    let anyFail = false;
    for (const r of rows) {
      if (!r.ok) anyFail = true;
      const integ = r.integrityOk ? "sha256 OK" : "MISMATCH!";
      const granted = r.granted.length > 0 ? r.granted.join(",") : "pure";
      const used = r.used.length > 0 ? r.used.join(",") : "pure";
      const status = r.ok
        ? "PASS"
        : r.unauthorized.length > 0
        ? `FAIL (unauthorized: ${r.unauthorized.join(",")})`
        : "FAIL (integrity)";
      console.log(
        r.name.padEnd(18) + integ.padEnd(14) + granted.padEnd(14) + used.padEnd(14) + status
      );
    }
    if (anyFail) process.exit(1);
  } catch (err: any) {
    console.error(err?.message ?? String(err));
    process.exit(1);
  }
} else if (args[0] === "install") {
  try {
    const root = findProjectRoot(process.cwd());
    if (!root) {
      console.error("[PKG] No tide.json found in current or parent directories.");
      process.exit(1);
    }
    const installed = installDependencies(root);
    console.log(
      installed.length > 0
        ? `Installed ${installed.length} package(s): ${installed.join(", ")}`
        : "No dependencies to install."
    );
  } catch (err: any) {
    console.error(err?.message ?? String(err));
    process.exit(1);
  }
} else if (args[0] === "test") {
  const nativeMode = args.includes("--native") || args.includes("-n");
  const testFilterIdx = args.findIndex((a) => a === "-t" || a === "--filter");
  const testFilter = testFilterIdx >= 0 ? (args[testFilterIdx + 1] ?? "").toLowerCase() : "";

  let targetArg = ".";
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-t" || a === "--filter") {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    targetArg = a;
    break;
  }
  const absTarget = path.resolve(targetArg);

  function discoverTestFiles(dirOrFile: string): string[] {
    if (!fs.existsSync(dirOrFile)) {
      console.error(`Error: path not found: ${dirOrFile}`);
      process.exit(1);
    }
    const stat = fs.statSync(dirOrFile);
    if (stat.isFile()) return [dirOrFile];
    const found: string[] = [];
    const walk = (d: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        if (
          entry.name === ".git" ||
          entry.name === "node_modules" ||
          entry.name === "tide_modules" ||
          entry.name === "target"
        ) {
          continue;
        }
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith("_test.tide")) found.push(full);
      }
    };
    walk(dirOrFile);
    return found.sort();
  }

  const testFiles = discoverTestFiles(absTarget);
  if (testFiles.length === 0) {
    console.log("No *_test.tide files found.");
    process.exit(0);
  }

  let odinBin: string | undefined;
  if (nativeMode) {
    odinBin = resolveOdinBin();
    if (!odinBin) {
      console.error("tide test --native: FAIL ('odin' binary not found in PATH or ~/.local/bin/odin)");
      process.exit(1);
    }
  }

  let totalPassed = 0;
  let totalFailed = 0;
  const totalStart = performance.now();

  for (const file of testFiles) {
    const rel = path.relative(process.cwd(), file) || path.basename(file);
    console.log(`\n${rel}:`);
    try {
      if (nativeMode) {
        const ast = monomorphizeProgram(loadProgramFromFile(file));
        verifyProgram(ast);
        const matchingTests = (ast.tests ?? []).filter(
          (t) => !testFilter || t.name.toLowerCase().includes(testFilter)
        );
        if (matchingTests.length === 0) {
          if (!testFilter) console.log("  (no test blocks)");
          continue;
        }
        const odin = emitOdin(ast, { testMode: true, testFilter });
        const pkgCollections = collectPackageOdinCollections(path.dirname(path.resolve(file)));
        const allCollectionFlags = [ODIN_COLLECTION_FLAG, ...pkgCollections].join(" ");
        const tmpBase = path.join(os.tmpdir(), `tide_test_${process.pid}_${Date.now()}`);
        const tmpOdin = `${tmpBase}.odin`;
        const tmpBin = `${tmpBase}.bin`;
        fs.writeFileSync(tmpOdin, odin, "utf8");
        try {
          execSync(
            `"${odinBin}" build "${tmpOdin}" -file ${allCollectionFlags} -o:none -use-separate-modules -out:"${tmpBin}"`,
            { stdio: "pipe" }
          );
          const runRes = spawnSync(tmpBin, [], { encoding: "utf8" });
          const stdoutLines = (runRes.stdout ?? "").split(/\r?\n/).filter(Boolean);
          let parsedAny = false;
          for (const line of stdoutLines) {
            if (line.startsWith("TIDE_TEST_PASS\t")) {
              parsedAny = true;
              const [, name, ms] = line.split("\t");
              totalPassed++;
              console.log(`  ✓ ${name} [${ms}ms]`);
            } else if (line.startsWith("TIDE_TEST_FAIL\t")) {
              parsedAny = true;
              const parts = line.split("\t");
              const name = parts[1] ?? "test";
              const ms = parts[2] ?? "0.00";
              const errMsg = parts.slice(3).join("\t");
              totalFailed++;
              console.error(`  ✗ ${name} [${ms}ms]`);
              if (errMsg) console.error(`      ${errMsg}`);
            } else {
              console.log(`    ${line}`);
            }
          }
          if (!parsedAny && runRes.status !== 0) {
            totalFailed++;
            console.error(`  ✗ (native test crashed with exit ${runRes.status})`);
            if (runRes.stderr) console.error(runRes.stderr);
          }
        } finally {
          if (fs.existsSync(tmpOdin)) fs.unlinkSync(tmpOdin);
          if (fs.existsSync(tmpBin)) fs.unlinkSync(tmpBin);
        }
      } else {
        const rawResults = runTideTestsFile(file);
        const results = testFilter
          ? rawResults.filter((r) => r.name.toLowerCase().includes(testFilter))
          : rawResults;
        if (results.length === 0) {
          if (!testFilter) console.log("  (no test blocks)");
          continue;
        }
        for (const r of results) {
          const ms = r.durationMs.toFixed(2);
          if (r.passed) {
            totalPassed++;
            console.log(`  ✓ ${r.name} [${ms}ms]`);
          } else {
            totalFailed++;
            console.error(`  ✗ ${r.name} [${ms}ms]`);
            if (r.error) console.error(`      ${r.error}`);
          }
        }
      }
    } catch (err: any) {
      totalFailed++;
      const src = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const rendered = err?.stderr
        ? err.stderr.toString()
        : src
          ? formatDiagnostic(err, src, rel)
          : err?.message ?? String(err);
      console.error(`  ✗ (compile/verify error)\n${rendered}`);
    }
  }

  const totalMs = (performance.now() - totalStart).toFixed(2);
  console.log(
    `\n${totalPassed} pass, ${totalFailed} fail (${testFiles.length} file${testFiles.length === 1 ? "" : "s"}) [${totalMs}ms]`
  );
  if (totalFailed > 0) process.exit(1);
} else if (args[0] === "fmt") {
  const writeInPlace = args.includes("--write") || args.includes("-w");
  const fmtTarget = args.slice(1).find((a) => !a.startsWith("-"));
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
  let runRelease = false;
  let targetArch: string | undefined;
  let showTimings = false;
  let runInterpreter = false;
  let startIdx = 0;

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
    } else if (arg === "--release") {
      runRelease = true;
    } else if (arg === "--target") {
      targetArch = args[++i];
      if (!targetArch) usage(1);
    } else if (arg === "--timings") {
      showTimings = true;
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

  // Zero-arg project mode: resolve entry point from tide.json
  if (!inputPath) {
    const root = findProjectRoot(process.cwd());
    if (root) {
      const m = readManifest(root);
      inputPath = path.resolve(root, m.entry ?? "src/main.tide");
    } else {
      usage(1);
    }
  }

  try {
    const t0 = performance.now();
    const rawAst = loadProgramFromFile(inputPath);
    const tLoad = performance.now();
    const ast = monomorphizeProgram(rawAst);
    const tMono = performance.now();
    verifyProgram(ast);
    const tVerify = performance.now();
    const odin = emitOdin(ast);
    const tEmit = performance.now();

    const pkgCollections = collectPackageOdinCollections(path.dirname(path.resolve(inputPath)));
    const allCollectionFlags = [ODIN_COLLECTION_FLAG, ...pkgCollections].join(" ");
    let tBackendStart = tEmit;
    let tBackendEnd = tEmit;
    let cacheHit = false;

    if (runOdinBuild) {
      const odinBin = resolveOdinBin();
      if (!odinBin) {
        console.error("odin build: FAIL ('odin' binary not found in PATH or ~/.local/bin/odin)");
        process.exit(1);
      }
      const baseName = path.basename(inputPath, path.extname(inputPath));
      const binOut = path.resolve(outputPath ?? `./${baseName}`);
      const targetFlag = targetArch ? `-target:${targetArch.replace(/\//g, "_")}` : "";
      const optFlags = [
        runRelease ? "-o:speed -no-bounds-check" : "-o:none -use-separate-modules",
        targetFlag,
      ]
        .filter(Boolean)
        .join(" ");
      const cacheKey = crypto
        .createHash("sha256")
        .update(odin)
        .update("\0")
        .update(optFlags)
        .update("\0")
        .update(allCollectionFlags)
        .digest("hex")
        .slice(0, 24);
      const cacheDir = path.join(os.homedir(), ".tide", "build-cache");
      const cachedBin = path.join(cacheDir, cacheKey);

      fs.mkdirSync(path.dirname(binOut), { recursive: true });
      tBackendStart = performance.now();
      if (fs.existsSync(cachedBin)) {
        fs.copyFileSync(cachedBin, binOut);
        fs.chmodSync(binOut, 0o755);
        cacheHit = true;
        tBackendEnd = performance.now();
        console.log(`Built native binary${runRelease ? " (release)" : ""} (cached): ${binOut}`);
      } else {
        const tmpOdin = `/tmp/tide_build_${baseName}.odin`;
        fs.writeFileSync(tmpOdin, odin, "utf8");
        try {
          execSync(`"${odinBin}" build "${tmpOdin}" -file ${allCollectionFlags} ${optFlags} -out:"${binOut}"`, {
            stdio: "pipe",
          });
          tBackendEnd = performance.now();
          try {
            fs.mkdirSync(cacheDir, { recursive: true });
            fs.copyFileSync(binOut, cachedBin);
          } catch {
            // non-fatal if cache write fails
          }
          console.log(`Built native binary${runRelease ? " (release)" : ""}: ${binOut}`);
        } catch (err: any) {
          console.error("odin build: FAIL\n" + (err?.stderr?.toString() ?? String(err)));
          process.exit(1);
        }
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
          execSync(`"${odinBin}" check "${checkFile}" -file ${allCollectionFlags}`, {
            stdio: "pipe",
          });
          console.log("odin check: PASS");
        } catch (err: any) {
          console.error("odin check: FAIL\n" + (err?.stderr?.toString() ?? String(err)));
          process.exit(1);
        }
      }
    }

    if (showTimings) {
      const loadMs = (tLoad - t0).toFixed(2);
      const monoMs = (tMono - tLoad).toFixed(2);
      const verifyMs = (tVerify - tMono).toFixed(2);
      const emitMs = (tEmit - tVerify).toFixed(2);
      const frontendMs = (tEmit - t0).toFixed(2);
      const backendMs = (tBackendEnd - tBackendStart).toFixed(2);
      console.log(
        `[timings] frontend=${frontendMs}ms (load/parse=${loadMs}ms, monomorph=${monoMs}ms, verify=${verifyMs}ms, emit=${emitMs}ms) | odin=${backendMs}ms${cacheHit ? " (cache hit)" : ""}`
      );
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
    const src =
      inputPath && fs.existsSync(inputPath) ? fs.readFileSync(inputPath, "utf8") : undefined;
    console.error(formatDiagnostic(err, src, inputPath));
    process.exit(1);
  }
}
