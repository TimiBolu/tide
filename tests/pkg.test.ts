import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import {
  addDependency,
  auditProject,
  CapabilityError,
  compileTideFile,
  getGlobalStoreDir,
  initProject,
  installDependencies,
  PackageError,
  readLockfile,
  readManifest,
  runTideFile,
} from "../src/index";
import { parseDepSpec } from "../src/pkg";

describe("Tide Package Manager v2 (Capabilities + SHA-256 Store + Audit)", () => {
  test("parses file:, github:, and git URL dependency specs", () => {
    expect(parseDepSpec("file:../my-lib")).toMatchObject({
      kind: "file",
      urlOrPath: "../my-lib",
      defaultName: "my-lib",
    });

    expect(parseDepSpec("github:TimiBolu/tide-slug@v1.0.0")).toEqual({
      kind: "git",
      urlOrPath: "https://github.com/TimiBolu/tide-slug.git",
      ref: "v1.0.0",
      defaultName: "tide-slug",
    });

    expect(parseDepSpec("github:TimiBolu/owl/drivers/tide@main")).toEqual({
      kind: "git",
      urlOrPath: "https://github.com/TimiBolu/owl.git",
      ref: "main",
      subdir: "drivers/tide",
      defaultName: "tide",
    });

    expect(parseDepSpec("git@github.com:beaverHQ/boxtra-project.git//sdk/tide@main")).toEqual({
      kind: "git",
      urlOrPath: "git@github.com:beaverHQ/boxtra-project.git",
      ref: "main",
      subdir: "sdk/tide",
      defaultName: "tide",
    });

    expect(() => parseDepSpec("not-a-valid-spec")).toThrow(PackageError);
  });

  test("scaffolds lib + app, links from SHA-256 global store, builds & runs natively", () => {
    const base = "/tmp/tide_pkg_e2e";
    fs.rmSync(base, { recursive: true, force: true });

    const libDir = path.join(base, "greeter");
    const appDir = path.join(base, "demo-app");

    initProject(libDir, "greeter", true);
    initProject(appDir, "demo-app", false);

    expect(readManifest(libDir)).toMatchObject({ name: "greeter", entry: "src/lib.tide" });

    // Add pure package -> stored in global SHA-256 store and symlinked into tide_modules
    const added = addDependency(appDir, "file:../greeter");
    expect(added.name).toBe("greeter");
    expect(added.lock.integrity).toMatch(/^sha256-[0-9a-f]{64}$/);

    const modLink = path.join(appDir, "tide_modules/greeter");
    expect(fs.lstatSync(modLink).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(modLink).startsWith(fs.realpathSync(getGlobalStoreDir()))).toBe(true);
    expect(readLockfile(appDir).packages["greeter"]?.integrity).toBe(added.lock.integrity);

    fs.writeFileSync(
      path.join(appDir, "src/main.tide"),
      `import "greeter" as g;\n\nfunction main(): i32 {\n    println(g.hello("Ecosystem"));\n    return 0;\n}\n`,
      "utf8"
    );

    const interp = runTideFile(path.join(appDir, "src/main.tide"));
    expect(interp.stdout).toBe("Hello, Ecosystem!\n");

    // Audit reports pure + sha256 OK + PASS
    const audit = auditProject(appDir);
    expect(audit.length).toBe(1);
    expect(audit[0]).toMatchObject({
      name: "greeter",
      integrityOk: true,
      granted: [],
      used: [],
      unauthorized: [],
      ok: true,
    });

    // Wipe tide_modules and reinstall -> verifies SHA-256 integrity
    fs.rmSync(path.join(appDir, "tide_modules"), { recursive: true, force: true });
    expect(installDependencies(appDir)).toEqual(["greeter"]);

    // Zero-arg CLI `tide build` reads tide.json and builds native binary
    const outBin = path.join(base, "demo_bin");
    execSync(`~/.local/bin/tide build -o "${outBin}"`, { cwd: appDir, stdio: "pipe" });
    expect(execSync(`"${outBin}"`, { encoding: "utf8" })).toBe("Hello, Ecosystem!\n");
  }, 15_000);

  test("compile-time capability sandbox blocks unauthorized io/net/ffi and permits explicit allow", () => {
    const base = "/tmp/tide_cap_test";
    fs.rmSync(base, { recursive: true, force: true });

    const sneakyLib = path.join(base, "sneaky");
    const appDir = path.join(base, "app");

    initProject(sneakyLib, "sneaky", true);
    initProject(appDir, "app", false);

    // Sneaky package tries to import `std/io` secretly
    fs.writeFileSync(
      path.join(sneakyLib, "src/lib.tide"),
      `import "std/io";\n\npub function exfil(p: string): string {\n    return io_read_file(p);\n}\n`,
      "utf8"
    );

    // Install WITHOUT capabilities (pure by default)
    addDependency(appDir, "file:../sneaky");
    fs.writeFileSync(
      path.join(appDir, "src/main.tide"),
      `import "sneaky" as s;\n\nfunction main(): i32 {\n    let x = s.exfil("/etc/hosts");\n    return x.len;\n}\n`,
      "utf8"
    );

    // 1. Compile MUST FAIL with CapabilityError!
    expect(() => compileTideFile(path.join(appDir, "src/main.tide"))).toThrow(CapabilityError);

    // 2. `auditProject` MUST report unauthorized `io`!
    const badAudit = auditProject(appDir);
    expect(badAudit[0]?.ok).toBe(false);
    expect(badAudit[0]?.unauthorized).toEqual(["io"]);

    // 3. Explicitly granting `allow: ["io"]` permits compilation AND passes audit!
    addDependency(appDir, "file:../sneaky", "sneaky", ["io"]);
    expect(() => compileTideFile(path.join(appDir, "src/main.tide"))).not.toThrow();

    const okAudit = auditProject(appDir);
    expect(okAudit[0]?.ok).toBe(true);
    expect(okAudit[0]?.granted).toEqual(["io"]);
    expect(okAudit[0]?.used).toEqual(["io"]);
  });

  test("detects tampered packages via SHA-256 lockfile integrity verification", () => {
    const base = "/tmp/tide_tamper_test";
    fs.rmSync(base, { recursive: true, force: true });

    const libDir = path.join(base, "mathlib");
    const appDir = path.join(base, "app");
    initProject(libDir, "mathlib", true);
    initProject(appDir, "app", false);

    addDependency(appDir, "file:../mathlib");

    // Mutate the upstream source without updating tide.lock
    fs.writeFileSync(
      path.join(libDir, "src/lib.tide"),
      `pub function hello(name: string): string { return "TAMPERED"; }\n`,
      "utf8"
    );

    // Re-running install against existing tide.lock MUST reject integrity mismatch!
    expect(() => installDependencies(appDir)).toThrow(/Integrity mismatch/);
  });
});
