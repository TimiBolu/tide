// Every example in the website's documentation is compiled here.
//
// The pages are Markdown under website/content. A fenced block's first
// word says what the block is, and the words after it say how it is held:
//
//   ```tide            a whole program. It must pass the checker and run.
//                      If a block marked `output` follows, the program
//                      must print exactly that.
//   ```tide check      a whole program that must pass the checker. It is
//                      not run: it needs a file, a socket, a clock or
//                      threads.
//   ```tide reject INV-3
//                      a whole program the compiler must refuse, with that
//                      code.
//   ```tide fragment   part of a program, shown to make one point. It is
//                      not compiled, so a page uses few of them.
//   ```tide file=name.tide
//                      a second file of the program in the next block that
//                      imports it.
//
// Set DOCS_NATIVE=1 to also build each run program with Odin and require
// the same output from the binary.

import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { compileTideFile, interpretProgram } from "../src/index";

const CONTENT = path.resolve(import.meta.dir, "../website/content");
const SPEC = path.resolve(import.meta.dir, "../SPEC.md");
const STD = path.resolve(import.meta.dir, "../std");
const RUNTIME = path.resolve(import.meta.dir, "../runtime");

interface Block {
  page: string;
  line: number;
  kind: "run" | "check" | "reject" | "fragment" | "file";
  code: string;
  rejectCode?: string;
  fileName?: string;
  output?: string;
}

function pages(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? pages(path.join(dir, entry.name))
        : entry.name.endsWith(".md")
          ? [path.join(dir, entry.name)]
          : [],
    )
    .sort();
}

function blocksOf(file: string): Block[] {
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const page = path.relative(CONTENT, file);
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(\S+)?\s*(.*)$/.exec(lines[i]!);
    if (!open) continue;
    const start = i;
    const body: string[] = [];
    for (i++; i < lines.length && !/^```\s*$/.test(lines[i]!); i++) body.push(lines[i]!);
    const [lang, words] = [open[1] ?? "", open[2]!.trim()];
    if (lang === "output") {
      const last = blocks[blocks.length - 1];
      if (!last || last.kind !== "run" || last.output !== undefined) {
        throw new Error(`${page}:${start + 1}: an output block must follow a program that is run`);
      }
      last.output = body.join("\n") + "\n";
      continue;
    }
    if (lang !== "tide") continue;
    const code = body.join("\n") + "\n";
    const block: Block = { page, line: start + 1, kind: "run", code };
    const file = /^file=(\S+)$/.exec(words);
    const reject = /^reject (\S+)$/.exec(words);
    if (words === "check") block.kind = "check";
    else if (words === "fragment") block.kind = "fragment";
    else if (file) (block.kind = "file"), (block.fileName = file[1]);
    else if (reject) (block.kind = "reject"), (block.rejectCode = reject[1]);
    else if (words !== "") throw new Error(`${page}:${start + 1}: unknown block words '${words}'`);
    blocks.push(block);
  }
  return blocks;
}

function odinBin(): string | undefined {
  for (const bin of ["odin", path.join(process.env.HOME ?? "", ".local/bin/odin")]) {
    try {
      execSync(`"${bin}" version`, { stdio: "pipe" });
      return bin;
    } catch {
      // try the next
    }
  }
  return undefined;
}

const NATIVE = process.env.DOCS_NATIVE === "1" ? odinBin() : undefined;
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "tide-docs-"));

describe("documentation examples", () => {
  // The reference is SPEC.md, whose blocks show grammar and parts of
  // programs. It is held to the specification by the copy test below.
  for (const file of pages(CONTENT).filter((file) => !file.includes(`${path.sep}reference${path.sep}`))) {
    const blocks = blocksOf(file);
    const checked = blocks.filter((block) => block.kind !== "fragment" && block.kind !== "file");
    if (checked.length === 0) continue;
    test(path.relative(CONTENT, file), () => {
      let pendingFiles: Block[] = [];
      for (const [index, block] of blocks.entries()) {
        if (block.kind === "fragment") continue;
        if (block.kind === "file") {
          pendingFiles.push(block);
          continue;
        }
        const where = `${block.page}:${block.line}`;
        const dir = path.join(SCRATCH, `${path.basename(file, ".md")}-${index}`);
        fs.mkdirSync(dir, { recursive: true });
        for (const extra of pendingFiles) fs.writeFileSync(path.join(dir, extra.fileName!), extra.code);
        pendingFiles = [];
        const entry = path.join(dir, "main.tide");
        fs.writeFileSync(entry, block.code);

        if (block.kind === "reject") {
          let message = "";
          try {
            compileTideFile(entry);
          } catch (error) {
            message = String((error as Error).message ?? error);
            const code = (error as { code?: string }).code ?? "";
            expect(`${where}: ${code} ${message}`).toContain(block.rejectCode!);
            continue;
          }
          throw new Error(`${where}: the compiler accepted a program the page says it refuses`);
        }

        let compiled;
        try {
          compiled = compileTideFile(entry);
        } catch (error) {
          throw new Error(`${where}: ${String((error as Error).message ?? error)}`);
        }
        if (block.kind === "check") continue;

        let printed: string;
        try {
          printed = interpretProgram(compiled.ast).stdout;
        } catch (error) {
          throw new Error(`${where}: failed when run: ${String((error as Error).message ?? error)}`);
        }
        if (block.output !== undefined) {
          expect(`${where}\n${printed}`).toBe(`${where}\n${block.output}`);
        }
        if (NATIVE) {
          const odin = path.join(dir, "main.odin");
          const bin = path.join(dir, "main_bin");
          fs.writeFileSync(odin, compiled.odin);
          try {
            execSync(`"${NATIVE}" build "${odin}" -file -collection:tide="${RUNTIME}" -out:"${bin}"`, {
              stdio: "pipe",
            });
          } catch (error) {
            const e = error as { stdout?: Buffer; stderr?: Buffer };
            throw new Error(`${where}: odin build failed:\n${e.stdout ?? ""}${e.stderr ?? ""}`);
          }
          const native = execSync(`"${bin}"`, { encoding: "utf8" });
          expect(`${where} (native)\n${native}`).toBe(`${where} (native)\n${block.output ?? printed}`);
        }
      }
      // A page of native builds takes minutes, not the runner's five seconds.
    }, NATIVE ? 3_600_000 : 60_000);
  }
});

describe("documentation coverage", () => {
  // The site is built from the website folder alone, so it carries a copy.
  test("the reference on the website is SPEC.md", () => {
    const copy = path.join(CONTENT, "reference", "spec.md");
    expect(fs.readFileSync(copy, "utf8")).toBe(fs.readFileSync(SPEC, "utf8"));
  });

  test("every link between pages leads to a page", () => {
    const slugs = new Set<string>();
    for (const file of pages(CONTENT)) {
      const [section, name] = path.relative(CONTENT, file).split(path.sep) as [string, string];
      if (section !== "reference") slugs.add(`/docs/${section}/${name.replace(/\.md$/, "").replace(/^\d+-/, "")}`);
    }
    for (const heading of fs.readFileSync(SPEC, "utf8").matchAll(/^## \d+\. (.+)$/gm)) {
      const slug = heading[1]!.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      slugs.add(`/docs/reference/${slug}`);
    }
    slugs.add("/docs");
    const broken: string[] = [];
    for (const file of pages(CONTENT)) {
      for (const link of fs.readFileSync(file, "utf8").matchAll(/\]\((\/[^)#\s]*)(#[^)\s]*)?\)/g)) {
        if (link[1] === "/playground" || link[1] === "/") continue;
        if (!slugs.has(link[1]!)) broken.push(`${path.relative(CONTENT, file)}: ${link[1]}`);
      }
    }
    expect(broken).toEqual([]);
  });

  test("every function of the standard library is in its reference page", () => {
    const missing: string[] = [];
    for (const name of fs.readdirSync(STD).filter((file) => file.endsWith(".tide"))) {
      const module = name.replace(/\.tide$/, "");
      const page = path.join(CONTENT, "std", `${module}.md`);
      const text = fs.existsSync(page) ? fs.readFileSync(page, "utf8") : "";
      const source = fs.readFileSync(path.join(STD, name), "utf8");
      // An extern is called by the name after `as`, when it has one.
      const declaration = /^\s*(?:pub\s+)?(?:extern\s+"[^"]*"\s+)?(?:fn|const)\s+([A-Za-z_][A-Za-z0-9_]*)[^;{]*/gm;
      for (const declared of source.matchAll(declaration)) {
        const name = /\)\s*:[^;{]*\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(declared[0])?.[1] ?? declared[1]!;
        if (!new RegExp(`\\b${name}\\b`).test(text)) missing.push(`std/${module}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
