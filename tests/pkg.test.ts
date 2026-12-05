import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import {
  addDependency,
  compileTideFile,
  initProject,
  installDependencies,
  PackageError,
  readLockfile,
  readManifest,
  runTideFile,
} from "../src/index";
import { parseDepSpec } from "../src/pkg";

describe("Tide Package Manager (tide.json + tide.lock + tide_modules)", () => {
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

    expect(() => parseDepSpec("not-a-valid-spec")).toThrow(PackageError);
  });

  test("scaffolds lib + app, adds dependency, installs into tide_modules, builds & runs natively", () => {
    const base = "/tmp/tide_pkg_e2e";
    fs.rmSync(base, { recursive: true, force: true });

    const libDir = path.join(base, "greeter");
    const appDir = path.join(base, "demo-app");

    // 1. Scaffold library & app
    initProject(libDir, "greeter", true);
    initProject(appDir, "demo-app", false);

    expect(readManifest(libDir)).toMatchObject({
      name: "greeter",
      entry: "src/lib.tide",
    });
    expect(readManifest(appDir)).toMatchObject({
      name: "demo-app",
      entry: "src/main.tide",
    });

    // 2. Add local library package to app
    const added = addDependency(appDir, "file:../greeter");
    expect(added.name).toBe("greeter");
    expect(fs.existsSync(path.join(appDir, "tide_modules/greeter/src/lib.tide"))).toBe(true);
    expect(readLockfile(appDir).packages["greeter"]?.source).toBe("file:../greeter");

    // 3. Use installed package via `import "greeter" as g;` in app's src/main.tide
    fs.writeFileSync(
      path.join(appDir, "src/main.tide"),
      `import "greeter" as g;\n\nfunction main(): i32 {\n    println(g.hello("Ecosystem"));\n    return 0;\n}\n`,
      "utf8"
    );

    // 4. Verify interpreter execution
    const interp = runTideFile(path.join(appDir, "src/main.tide"));
    expect(interp.stdout).toBe("Hello, Ecosystem!\n");
    expect(interp.exitValue).toBe(0);

    // 5. Delete tide_modules and reinstall cleanly via `installDependencies`
    fs.rmSync(path.join(appDir, "tide_modules"), { recursive: true, force: true });
    const installed = installDependencies(appDir);
    expect(installed).toEqual(["greeter"]);
    expect(fs.existsSync(path.join(appDir, "tide_modules/greeter/src/lib.tide"))).toBe(true);

    // 6. Zero-arg CLI `tide build` from inside appDir reads tide.json and produces native binary
    const outBin = path.join(base, "demo_bin");
    execSync(`~/.local/bin/tide build -o "${outBin}"`, {
      cwd: appDir,
      stdio: "pipe",
    });
    const nativeStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
    expect(nativeStdout).toBe("Hello, Ecosystem!\n");
  }, 15_000);
});
