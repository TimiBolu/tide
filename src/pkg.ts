import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import type { Program } from "./ast";
import { parseSource } from "./parser";

// ============================================================================
// Tide Package Manager v2 (Capability-Safe + Content-Addressed Global Store)
//   - Per-package compile-time capabilities: pure by default, explicit `allow`
//   - Global SHA-256 store (`~/.tide/store/<hash>`) with tamper verification
//   - `tide audit` supply-chain transparency report
// ============================================================================

export type PackageCapability = "io" | "net" | "os" | "ffi";

export const ALL_CAPABILITIES: readonly PackageCapability[] = [
  "io",
  "net",
  "os",
  "ffi",
];

export type DependencySpec =
  | string
  | {
      source: string;
      allow?: PackageCapability[];
    };

export interface TideManifest {
  name: string;
  version: string;
  entry?: string;
  dependencies?: Record<string, DependencySpec>;
}

export interface LockEntry {
  source: string;
  resolved: string;  // git commit SHA or canonical local path
  integrity: string; // "sha256-<hex>"
}

export interface TideLockfile {
  lockfileVersion: 1;
  packages: Record<string, LockEntry>;
}

export interface AuditRow {
  name: string;
  integrityOk: boolean;
  integrityHash: string;
  granted: PackageCapability[];
  used: PackageCapability[];
  unauthorized: PackageCapability[];
  ok: boolean;
}

export class PackageError extends Error {
  constructor(message: string) {
    super(`[PKG] ${message}`);
  }
}

export class CapabilityError extends Error {
  constructor(
    public readonly pkgName: string,
    public readonly capability: PackageCapability,
    message: string
  ) {
    super(`[CAP] ${message}`);
  }
}

export function getGlobalStoreDir(): string {
  return process.env.TIDE_STORE_DIR ?? path.join(process.env.HOME ?? "/tmp", ".tide", "store");
}

export function normalizeDepSpec(spec: DependencySpec): {
  source: string;
  allow: PackageCapability[];
} {
  if (typeof spec === "string") {
    return { source: spec, allow: [] };
  }
  return { source: spec.source, allow: spec.allow ?? [] };
}

export function findProjectRoot(startDir: string): string | undefined {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, "tide.json"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    cur = parent;
  }
}

export function readManifest(projectRoot: string): TideManifest {
  const file = path.join(projectRoot, "tide.json");
  if (!fs.existsSync(file)) {
    throw new PackageError(`No tide.json found in '${projectRoot}'`);
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as TideManifest;
  } catch (err: any) {
    throw new PackageError(`Invalid tide.json: ${err?.message ?? String(err)}`);
  }
}

export function writeManifest(projectRoot: string, manifest: TideManifest): void {
  const file = path.join(projectRoot, "tide.json");
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

export function readLockfile(projectRoot: string): TideLockfile {
  const file = path.join(projectRoot, "tide.lock");
  if (!fs.existsSync(file)) {
    return { lockfileVersion: 1, packages: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as TideLockfile;
  } catch {
    return { lockfileVersion: 1, packages: {} };
  }
}

export function writeLockfile(projectRoot: string, lock: TideLockfile): void {
  const file = path.join(projectRoot, "tide.lock");
  fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n", "utf8");
}

// ============================================================================
// Content-Addressed SHA-256 Hashing
// ============================================================================

export function hashDirectory(dirPath: string): string {
  const hash = crypto.createHash("sha256");
  const files: string[] = [];

  const walk = (cur: string) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "tide_modules") continue;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  };

  walk(dirPath);
  for (const file of files) {
    const rel = path.relative(dirPath, file).replace(/\\/g, "/");
    hash.update(`FILE:${rel}\0`);
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return `sha256-${hash.digest("hex")}`;
}

// ============================================================================
// Static Capability Detection (Compile-Time Supply-Chain Sandbox)
// ============================================================================

const PURE_ODIN_PKGS = new Set(["core:math", "core:strings", "tide:tidebytes", "tide:tidejson", "tide:tidecrypto"]);

export function detectProgramCapabilities(prog: Program): {
  cap: PackageCapability;
  reason: string;
}[] {
  const found: { cap: PackageCapability; reason: string }[] = [];

  for (const imp of prog.imports ?? []) {
    const norm = imp.path.replace(/\.tide$/, "");
    if (norm === "std/io" || norm === "std/fs") {
      found.push({ cap: "io", reason: `import "${imp.path}"` });
    } else if (norm === "std/net" || norm === "std/http" || norm === "std/http_client") {
      found.push({ cap: "net", reason: `import "${imp.path}"` });
    } else if (norm === "std/os") {
      found.push({ cap: "os", reason: `import "${imp.path}"` });
    }
  }

  for (const ex of prog.externs ?? []) {
    if (!ex.odinPkg) {
      found.push({ cap: "ffi", reason: `extern function ${ex.name}` });
    } else if (ex.odinPkg === "tide:tideio" || ex.odinPkg === "tide:tidefs") {
      found.push({ cap: "io", reason: `extern "${ex.odinPkg}" function ${ex.name}` });
    } else if (
      ex.odinPkg === "core:net" ||
      ex.odinPkg === "tide:tidenet" ||
      ex.odinPkg === "tide:tidehttp" ||
      ex.odinPkg === "tide:tideclient"
    ) {
      found.push({ cap: "net", reason: `extern "${ex.odinPkg}" function ${ex.name}` });
    } else if (ex.odinPkg === "core:os") {
      found.push({ cap: "os", reason: `extern "${ex.odinPkg}" function ${ex.name}` });
    } else if (!PURE_ODIN_PKGS.has(ex.odinPkg)) {
      found.push({ cap: "ffi", reason: `extern "${ex.odinPkg}" function ${ex.name}` });
    }
  }

  return found;
}

/**
 * Given a file path, determines if it belongs to an installed package under
 * `<root>/tide_modules/<pkgName>/` and returns its granted capabilities from `tide.json`.
 */
export function getPackageContextForFile(
  filePath: string
): { pkgName: string; projectRoot: string; allow: PackageCapability[] } | undefined {
  const abs = path.resolve(filePath);
  const marker = `${path.sep}tide_modules${path.sep}`;
  const idx = abs.lastIndexOf(marker);
  if (idx === -1) return undefined;

  const projectRoot = abs.slice(0, idx);
  const rest = abs.slice(idx + marker.length);
  const pkgName = rest.split(path.sep)[0];
  if (!pkgName) return undefined;

  const manifestPath = path.join(projectRoot, "tide.json");
  if (!fs.existsSync(manifestPath)) {
    return { pkgName, projectRoot, allow: [] };
  }
  const manifest = readManifest(projectRoot);
  const dep = manifest.dependencies?.[pkgName];
  const allow = dep ? normalizeDepSpec(dep).allow : [];
  return { pkgName, projectRoot, allow };
}

// ============================================================================
// Package Resolution & Odin Collection Discovery
// ============================================================================

export function resolvePackageImport(
  fromDir: string,
  importSpec: string
): string | undefined {
  const root = findProjectRoot(fromDir);
  if (!root) return undefined;

  const slashIdx = importSpec.indexOf("/");
  const pkgName = slashIdx === -1 ? importSpec : importSpec.slice(0, slashIdx);
  const subPath = slashIdx === -1 ? undefined : importSpec.slice(slashIdx + 1);

  const pkgDir = path.join(root, "tide_modules", pkgName);
  if (!fs.existsSync(pkgDir)) return undefined;

  if (subPath) {
    const withExt = subPath.endsWith(".tide") ? subPath : `${subPath}.tide`;
    const candidate = path.join(pkgDir, withExt);
    if (fs.existsSync(candidate)) return candidate;
    const srcCandidate = path.join(pkgDir, "src", withExt);
    if (fs.existsSync(srcCandidate)) return srcCandidate;
    return candidate;
  }

  const pkgManifestPath = path.join(pkgDir, "tide.json");
  if (fs.existsSync(pkgManifestPath)) {
    const m = readManifest(pkgDir);
    if (m.entry) return path.resolve(pkgDir, m.entry);
  }
  const libEntry = path.join(pkgDir, "src", "lib.tide");
  if (fs.existsSync(libEntry)) return libEntry;
  const idxEntry = path.join(pkgDir, "index.tide");
  if (fs.existsSync(idxEntry)) return idxEntry;

  return undefined;
}

export function collectPackageOdinCollections(fromDir: string): string[] {
  const root = findProjectRoot(fromDir);
  if (!root) return [];
  const modsDir = path.join(root, "tide_modules");
  if (!fs.existsSync(modsDir)) return [];

  const flags: string[] = [];
  for (const entry of fs.readdirSync(modsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const runtimeDir = path.join(modsDir, entry.name, "runtime");
    if (fs.existsSync(runtimeDir)) {
      const safeName = entry.name.replace(/[^A-Za-z0-9_]/g, "_");
      flags.push(`-collection:${safeName}="${runtimeDir}"`);
    }
  }
  return flags;
}

// ============================================================================
// Project Scaffolding & Dependency Installation
// ============================================================================

export function initProject(targetDir: string, name?: string, isLib = false): void {
  const absDir = path.resolve(targetDir);
  fs.mkdirSync(path.join(absDir, "src"), { recursive: true });

  const pkgName = name ?? path.basename(absDir).replace(/[^A-Za-z0-9_-]/g, "-");
  const entry = isLib ? "src/lib.tide" : "src/main.tide";

  const manifest: TideManifest = {
    name: pkgName,
    version: "0.1.0",
    entry,
    dependencies: {},
  };
  writeManifest(absDir, manifest);

  const entryFile = path.join(absDir, entry);
  if (!fs.existsSync(entryFile)) {
    const content = isLib
      ? `// ${pkgName} — Tide library\n\npub function hello(name: string): string {\n    return "Hello, \${name}!";\n}\n`
      : `// ${pkgName} — Tide application\n\nfunction main(): i32 {\n    let msg = "Hello from ${pkgName}!";\n    println(msg);\n    return 0;\n}\n`;
    fs.writeFileSync(entryFile, content, "utf8");
  }

  const gitignorePath = path.join(absDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, "tide_modules/\n*.odin\n", "utf8");
  }
}

export function parseDepSpec(spec: string): {
  kind: "file" | "git";
  urlOrPath: string;
  ref?: string;
  subdir?: string;
  defaultName: string;
} {
  if (spec.startsWith("file:")) {
    const p = spec.slice(5);
    const base = path.basename(path.resolve(p)).replace(/[^A-Za-z0-9_-]/g, "-");
    return { kind: "file", urlOrPath: p, defaultName: base };
  }

  let raw = spec;
  let ref: string | undefined;
  const atIdx = raw.lastIndexOf("@");
  if (atIdx > 0 && !raw.slice(atIdx).includes("/")) {
    ref = raw.slice(atIdx + 1);
    raw = raw.slice(0, atIdx);
  }

  if (raw.startsWith("github:")) {
    const slug = raw.slice(7);
    const parts = slug.split("/").filter(Boolean);
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      throw new PackageError(`Invalid github spec '${spec}'; expected github:owner/repo[/subdir][@ref]`);
    }
    const repoName = parts[1].replace(/\.git$/, "");
    const subdir = parts.length > 2 ? parts.slice(2).join("/") : undefined;
    return {
      kind: "git",
      urlOrPath: `https://github.com/${parts[0]}/${repoName}.git`,
      ref,
      ...(subdir ? { subdir } : {}),
      defaultName: subdir ? path.basename(subdir) : repoName,
    };
  }

  if (raw.startsWith("https://") || raw.startsWith("git@")) {
    let url = raw;
    let subdir: string | undefined;
    // Support monorepo subdirectory syntax: `git@github.com:org/repo.git//sub/dir` or `https://...git//sub/dir`
    const subIdx = raw.indexOf("//", raw.startsWith("https://") ? 8 : 0);
    if (subIdx > 0) {
      url = raw.slice(0, subIdx);
      subdir = raw.slice(subIdx + 2).replace(/^\/+/, "");
    }
    const base = path.basename(url).replace(/\.git$/, "");
    return {
      kind: "git",
      urlOrPath: url,
      ref,
      ...(subdir ? { subdir } : {}),
      defaultName: subdir ? path.basename(subdir) : base,
    };
  }

  throw new PackageError(
    `Unsupported dependency spec '${spec}'. Use 'file:../path', 'github:owner/repo[/subdir][@ref]', or a git URL.`
  );
}

/**
 * Fetches a package into a staging folder, computes its SHA-256 content hash,
 * stores it once in `~/.tide/store/<sha256>`, and symlinks `tide_modules/<name>`.
 */
function installOne(
  projectRoot: string,
  name: string,
  sourceSpec: string,
  locked?: LockEntry
): LockEntry {
  const storeRoot = getGlobalStoreDir();
  fs.mkdirSync(storeRoot, { recursive: true });

  const modsDir = path.join(projectRoot, "tide_modules");
  fs.mkdirSync(modsDir, { recursive: true });
  const linkPath = path.join(modsDir, name);

  const parsed = parseDepSpec(sourceSpec);
  const stageDir = path.join(storeRoot, `.stage_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(stageDir, { recursive: true });

  let resolvedRef: string;
  try {
    if (parsed.kind === "file") {
      const srcAbs = path.resolve(projectRoot, parsed.urlOrPath);
      if (!fs.existsSync(srcAbs)) {
        throw new PackageError(`Local package '${name}' not found at '${srcAbs}'`);
      }
      fs.cpSync(srcAbs, stageDir, {
        recursive: true,
        filter: (s) => !s.includes("tide_modules") && !s.includes(".git"),
      });
      resolvedRef = srcAbs;
    } else {
      const targetRef = locked?.resolved ?? parsed.ref;
      const cloneDir = parsed.subdir ? `${stageDir}_repo` : stageDir;
      if (parsed.subdir) fs.mkdirSync(cloneDir, { recursive: true });
      try {
        execSync(`git clone --quiet "${parsed.urlOrPath}" "${cloneDir}"`, { stdio: "pipe" });
        if (targetRef) {
          execSync(`git -C "${cloneDir}" checkout --quiet "${targetRef}"`, { stdio: "pipe" });
        }
        resolvedRef = execSync(`git -C "${cloneDir}" rev-parse HEAD`, { encoding: "utf8" }).trim();
        if (parsed.subdir) {
          const subAbs = path.join(cloneDir, parsed.subdir);
          if (!fs.existsSync(subAbs)) {
            throw new PackageError(`Subdirectory '${parsed.subdir}' not found in '${parsed.urlOrPath}'`);
          }
          fs.cpSync(subAbs, stageDir, {
            recursive: true,
            filter: (s) => !s.includes("tide_modules") && !s.includes(".git"),
          });
        } else {
          fs.rmSync(path.join(stageDir, ".git"), { recursive: true, force: true });
        }
      } finally {
        if (parsed.subdir) fs.rmSync(cloneDir, { recursive: true, force: true });
      }
    }

    const integrity = hashDirectory(stageDir);
    if (locked?.integrity && locked.integrity !== integrity) {
      throw new PackageError(
        `Integrity mismatch for '${name}': lockfile expects ${locked.integrity}, got ${integrity}`
      );
    }

    const storeSlot = path.join(storeRoot, integrity.replace("sha256-", ""));
    if (!fs.existsSync(storeSlot)) {
      fs.renameSync(stageDir, storeSlot);
    } else {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }

    // Link tide_modules/<name> -> ~/.tide/store/<hash> (0 bytes duplicated!)
    fs.rmSync(linkPath, { recursive: true, force: true });
    fs.symlinkSync(storeSlot, linkPath, "dir");

    return { source: sourceSpec, resolved: resolvedRef, integrity };
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

export function addDependency(
  projectRoot: string,
  spec: string,
  aliasName?: string,
  allow: PackageCapability[] = []
): { name: string; lock: LockEntry } {
  const manifest = readManifest(projectRoot);
  const parsed = parseDepSpec(spec);
  const name = aliasName ?? parsed.defaultName;

  manifest.dependencies = manifest.dependencies ?? {};
  manifest.dependencies[name] =
    allow.length > 0 ? { source: spec, allow } : spec;
  writeManifest(projectRoot, manifest);

  const lock = readLockfile(projectRoot);
  const entry = installOne(projectRoot, name, spec);
  lock.packages[name] = entry;
  writeLockfile(projectRoot, lock);

  return { name, lock: entry };
}

export function installDependencies(projectRoot: string): string[] {
  const manifest = readManifest(projectRoot);
  const deps = manifest.dependencies ?? {};
  const lock = readLockfile(projectRoot);
  const installed: string[] = [];

  for (const [name, rawSpec] of Object.entries(deps)) {
    const { source } = normalizeDepSpec(rawSpec);
    const existingLock = lock.packages[name]?.source === source ? lock.packages[name] : undefined;
    const entry = installOne(projectRoot, name, source, existingLock);
    lock.packages[name] = entry;
    installed.push(name);
  }

  writeLockfile(projectRoot, lock);
  return installed;
}

// ============================================================================
// Supply-Chain Audit (`tide audit`)
// ============================================================================

export function auditProject(projectRoot: string): AuditRow[] {
  const manifest = readManifest(projectRoot);
  const lock = readLockfile(projectRoot);
  const deps = manifest.dependencies ?? {};
  const rows: AuditRow[] = [];

  for (const [name, rawSpec] of Object.entries(deps)) {
    const { allow } = normalizeDepSpec(rawSpec);
    const pkgDir = path.join(projectRoot, "tide_modules", name);
    const lockEntry = lock.packages[name];

    if (!fs.existsSync(pkgDir)) {
      rows.push({
        name,
        integrityOk: false,
        integrityHash: "MISSING",
        granted: allow,
        used: [],
        unauthorized: [],
        ok: false,
      });
      continue;
    }

    const realDir = fs.realpathSync(pkgDir);
    const actualHash = hashDirectory(realDir);
    const integrityOk = !lockEntry?.integrity || lockEntry.integrity === actualHash;

    // Scan every .tide file in the package for required capabilities
    const usedSet = new Set<PackageCapability>();
    const scanDir = (cur: string) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "tide_modules") continue;
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) scanDir(full);
        else if (entry.isFile() && entry.name.endsWith(".tide")) {
          const prog = parseSource(fs.readFileSync(full, "utf8"));
          for (const req of detectProgramCapabilities(prog)) {
            usedSet.add(req.cap);
          }
        }
      }
    };
    scanDir(realDir);

    const used = [...usedSet];
    const allowSet = new Set(allow);
    const unauthorized = used.filter((c) => !allowSet.has(c));

    rows.push({
      name,
      integrityOk,
      integrityHash: actualHash.slice(0, 19),
      granted: allow,
      used,
      unauthorized,
      ok: integrityOk && unauthorized.length === 0,
    });
  }

  return rows;
}
