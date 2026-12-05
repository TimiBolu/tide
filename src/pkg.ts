import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";

// ============================================================================
// Tide Package Manager (tide.json + tide.lock + tide_modules/)
// Git-native, zero-registry-lock-in, reproducible package management.
// ============================================================================

export interface TideManifest {
  name: string;
  version: string;
  entry?: string; // defaults to "src/main.tide" for apps or "src/lib.tide" for libs
  dependencies?: Record<string, string>;
}

export interface LockEntry {
  source: string;
  resolved: string; // git commit SHA or canonical local path
}

export interface TideLockfile {
  lockfileVersion: 1;
  packages: Record<string, LockEntry>;
}

export class PackageError extends Error {
  constructor(message: string) {
    super(`[PKG] ${message}`);
  }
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

/**
 * Resolves a package import like `import "slug";` or `import "slug/extra";`
 * by walking up from `fromDir` to find `tide_modules/<pkgName>`.
 */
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

  // Entry point from package's tide.json, or fallback to src/lib.tide / index.tide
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

/**
 * Collects Odin `-collection:<pkg>=<pkg>/runtime` flags for any installed packages
 * that ship native Odin runtime bindings under `tide_modules/<pkg>/runtime/`.
 */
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

/**
 * Scaffolds a new Tide project in `targetDir`.
 */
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

/**
 * Parses a dependency spec (`file:../foo`, `github:owner/repo@ref`, `https://...git@ref`)
 * and infers a default package name if not explicitly provided.
 */
export function parseDepSpec(spec: string): {
  kind: "file" | "git";
  urlOrPath: string;
  ref?: string;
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
    const slug = raw.slice(7); // owner/repo
    const parts = slug.split("/");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new PackageError(`Invalid github spec '${spec}'; expected github:owner/repo[@ref]`);
    }
    const repoName = parts[1].replace(/\.git$/, "");
    return {
      kind: "git",
      urlOrPath: `https://github.com/${parts[0]}/${repoName}.git`,
      ref,
      defaultName: repoName,
    };
  }

  if (raw.startsWith("https://") || raw.startsWith("git@")) {
    const base = path.basename(raw).replace(/\.git$/, "");
    return { kind: "git", urlOrPath: raw, ref, defaultName: base };
  }

  throw new PackageError(
    `Unsupported dependency spec '${spec}'. Use 'file:../path', 'github:owner/repo[@ref]', or a git URL.`
  );
}

/**
 * Installs a single dependency into `tide_modules/<name>` and returns its lock entry.
 */
function installOne(
  projectRoot: string,
  name: string,
  spec: string,
  locked?: LockEntry
): LockEntry {
  const modsDir = path.join(projectRoot, "tide_modules");
  fs.mkdirSync(modsDir, { recursive: true });
  const destDir = path.join(modsDir, name);

  const parsed = parseDepSpec(spec);

  if (parsed.kind === "file") {
    const srcAbs = path.resolve(projectRoot, parsed.urlOrPath);
    if (!fs.existsSync(srcAbs)) {
      throw new PackageError(`Local package '${name}' not found at '${srcAbs}'`);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.cpSync(srcAbs, destDir, {
      recursive: true,
      filter: (s) => !s.includes("tide_modules") && !s.includes(".git"),
    });
    return { source: spec, resolved: srcAbs };
  }

  // Git dependency
  fs.rmSync(destDir, { recursive: true, force: true });
  const targetRef = locked?.resolved ?? parsed.ref;
  try {
    execSync(`git clone --quiet "${parsed.urlOrPath}" "${destDir}"`, { stdio: "pipe" });
    if (targetRef) {
      execSync(`git -C "${destDir}" checkout --quiet "${targetRef}"`, { stdio: "pipe" });
    }
    const sha = execSync(`git -C "${destDir}" rev-parse HEAD`, { encoding: "utf8" }).trim();
    // Clean .git metadata inside tide_modules
    fs.rmSync(path.join(destDir, ".git"), { recursive: true, force: true });
    return { source: spec, resolved: sha };
  } catch (err: any) {
    throw new PackageError(
      `Failed to install git package '${name}' (${spec}): ${err?.stderr?.toString() ?? err?.message}`
    );
  }
}

/**
 * Adds a dependency to `tide.json`, installs it into `tide_modules/`, and updates `tide.lock`.
 */
export function addDependency(
  projectRoot: string,
  spec: string,
  aliasName?: string
): { name: string; lock: LockEntry } {
  const manifest = readManifest(projectRoot);
  const parsed = parseDepSpec(spec);
  const name = aliasName ?? parsed.defaultName;

  manifest.dependencies = manifest.dependencies ?? {};
  manifest.dependencies[name] = spec;
  writeManifest(projectRoot, manifest);

  const lock = readLockfile(projectRoot);
  const entry = installOne(projectRoot, name, spec);
  lock.packages[name] = entry;
  writeLockfile(projectRoot, lock);

  return { name, lock: entry };
}

/**
 * Installs all dependencies declared in `tide.json` (honoring `tide.lock` pins when present).
 */
export function installDependencies(projectRoot: string): string[] {
  const manifest = readManifest(projectRoot);
  const deps = manifest.dependencies ?? {};
  const lock = readLockfile(projectRoot);
  const installed: string[] = [];

  for (const [name, spec] of Object.entries(deps)) {
    const existingLock = lock.packages[name]?.source === spec ? lock.packages[name] : undefined;
    const entry = installOne(projectRoot, name, spec, existingLock);
    lock.packages[name] = entry;
    installed.push(name);
  }

  writeLockfile(projectRoot, lock);
  return installed;
}
