// The documentation: Markdown under website/content, turned into pages.
//
// The tour is one file per chapter, in the order of their file names. The
// reference is SPEC.md, one page per numbered section. The standard
// library is one file per module. tests/docs.test.ts compiles every
// example in them.

import { Marked, type Tokens } from "marked";

export interface DocPage {
  section: SectionId;
  slug: string;
  title: string;
  html: string;
  /** The `##` headings of the page, for its own table of contents. */
  headings: { id: string; text: string }[];
}

export type SectionId = "tour" | "reference" | "std";

export interface DocSection {
  id: SectionId;
  title: string;
  blurb: string;
  pages: DocPage[];
}

const tourFiles = import.meta.glob("../../content/tour/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const stdFiles = import.meta.glob("../../content/std/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const specFiles = import.meta.glob("../../content/reference/spec.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const KEYWORDS = new Set([
  "fn", "let", "var", "const", "struct", "enum", "union", "trait", "impl", "for", "while", "if", "else", "match",
  "case", "default", "return", "break", "continue", "import", "pub", "extern", "as", "in", "of", "arena", "pool",
  "isolate", "on", "parallel", "task", "defer", "test", "type", "use", "self", "true", "false", "json", "mut",
]);
const TYPES = new Set([
  "void", "bool", "string", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "f32", "f64", "int", "Json",
  "List", "Map", "Option", "Result", "Some", "None", "Ok", "Err", "Handle", "Arena",
]);

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Tide source with its comments, strings, numbers and keywords marked. */
function highlight(code: string): string {
  const token = /(\/\/[^\n]*)|("(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\b\d[\d_]*(?:\.\d+)?\b)|(@?[A-Za-z_][A-Za-z0-9_]*)/g;
  let out = "";
  let last = 0;
  for (const match of code.matchAll(token)) {
    out += escape(code.slice(last, match.index));
    last = match.index + match[0].length;
    const text = escape(match[0]);
    if (match[1]) out += `<span class="tk-comment">${text}</span>`;
    else if (match[2]) out += `<span class="tk-string">${text}</span>`;
    else if (match[3]) out += `<span class="tk-number">${text}</span>`;
    else if (KEYWORDS.has(match[0])) out += `<span class="tk-keyword">${text}</span>`;
    else if (TYPES.has(match[0])) out += `<span class="tk-type">${text}</span>`;
    else out += text;
  }
  return out + escape(code.slice(last));
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function render(markdown: string): { html: string; headings: DocPage["headings"] } {
  const headings: DocPage["headings"] = [];
  const used = new Map<string, number>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      code({ text, lang }: Tokens.Code) {
        const [language, ...words] = (lang ?? "").split(/\s+/);
        if (language === "tide") {
          const reject = words[0] === "reject" ? words[1] : undefined;
          const file = /^file=(.+)$/.exec(words[0] ?? "")?.[1];
          const label = reject
            ? `<div class="doc-label doc-label-reject">Refused by the compiler: ${escape(reject)}</div>`
            : file
              ? `<div class="doc-label">${escape(file)}</div>`
              : "";
          // A second file of an example may be a text file the program embeds.
          const body = file && !file.endsWith(".tide") ? escape(text) : highlight(text);
          return `<div class="doc-code${reject ? " doc-code-reject" : ""}">${label}<pre class="tide-pre"><code>${body}</code></pre></div>`;
        }
        if (language === "output") {
          return `<div class="doc-code doc-output"><div class="doc-label">Prints</div><pre class="tide-pre"><code>${escape(text)}</code></pre></div>`;
        }
        return `<div class="doc-code"><pre class="tide-pre"><code>${escape(text)}</code></pre></div>`;
      },
      heading({ tokens, depth }: Tokens.Heading) {
        const inner = this.parser.parseInline(tokens);
        const base = slugify(inner.replace(/<[^>]+>/g, "")) || "section";
        const seen = used.get(base) ?? 0;
        used.set(base, seen + 1);
        const id = seen === 0 ? base : `${base}-${seen + 1}`;
        if (depth === 2) headings.push({ id, text: inner.replace(/<[^>]+>/g, "") });
        return `<h${depth} id="${id}"><a class="doc-anchor" href="#${id}">${inner}</a></h${depth}>\n`;
      },
      codespan({ text }: Tokens.Codespan) {
        return `<code class="tide-code">${escape(text)}</code>`;
      },
      table(token: Tokens.Table) {
        const cell = (c: Tokens.TableCell, tag: string) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`;
        const head = `<tr>${token.header.map((c) => cell(c, "th")).join("")}</tr>`;
        const body = token.rows.map((row) => `<tr>${row.map((c) => cell(c, "td")).join("")}</tr>`).join("");
        return `<div class="doc-table"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
      },
    },
  });
  return { html: marked.parse(markdown, { async: false }) as string, headings };
}

/** A page from a file that opens with its `# Title`. */
function page(section: SectionId, slug: string, markdown: string): DocPage {
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1]?.replace(/`/g, "") ?? slug;
  const body = markdown.replace(/^#\s+.+\n/, "");
  return { section, slug, title, ...render(body) };
}

function byName(files: Record<string, string>): [string, string][] {
  return Object.entries(files)
    .map(([path, text]) => [path.split("/").pop()!.replace(/\.md$/, ""), text] as [string, string])
    .sort(([a], [b]) => a.localeCompare(b));
}

function tour(): DocPage[] {
  return byName(tourFiles).map(([name, text]) => page("tour", name.replace(/^\d+-/, ""), text));
}

function std(): DocPage[] {
  return byName(stdFiles).map(([name, text]) => page("std", name, text));
}

/** SPEC.md, cut at its numbered `## N. Title` headings. */
function reference(): DocPage[] {
  const spec = Object.values(specFiles)[0] ?? "";
  const parts = spec.split(/^(?=## \d+\. )/m);
  const pages: DocPage[] = [];
  for (const part of parts) {
    const heading = /^## (\d+)\. (.+)$/m.exec(part);
    if (!heading) continue;
    const body = part.replace(/^## .+\n/, "").replace(/^###/gm, "##");
    // A link to another section of the specification is a link to its page.
    pages.push({ section: "reference", slug: slugify(heading[2]!), title: `${heading[1]}. ${heading[2]!.replace(/`/g, "")}`, ...render(body) });
  }
  return pages;
}

export const SECTIONS: DocSection[] = [
  {
    id: "tour",
    title: "The tour",
    blurb: "Tide from the first program to isolates, one idea at a time. Read it in order.",
    pages: tour(),
  },
  {
    id: "reference",
    title: "Reference",
    blurb: "The language specification: grammar, types, memory, the five invariants and how each construct becomes Odin.",
    pages: reference(),
  },
  {
    id: "std",
    title: "Standard library",
    blurb: "Every module of the standard library, with every function in it.",
    pages: std(),
  },
];

export function findPage(section: string, slug: string): DocPage | undefined {
  return SECTIONS.find((s) => s.id === section)?.pages.find((p) => p.slug === slug);
}

/** The pages before and after one, within its section. */
export function neighbours(target: DocPage): { previous?: DocPage; next?: DocPage } {
  const pages = SECTIONS.find((s) => s.id === target.section)?.pages ?? [];
  const at = pages.findIndex((p) => p.slug === target.slug);
  return { previous: pages[at - 1], next: pages[at + 1] };
}
