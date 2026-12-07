import { parseSource } from "./parser";

// ============================================================================
// Tide v2.0 Source Formatter (Prettier/rustfmt-style, Multiline-String Safe)
// ============================================================================

const MAX_LINE_LEN = 100;

interface LineScanState {
  inRawString: boolean;
  inBlockComment: boolean;
}

interface LineMetrics {
  leadingClose: number;
  netDelta: number;
  endState: LineScanState;
}

interface Segment {
  kind: "code" | "protected";
  text: string;
}

/**
 * Splits a single line into code segments vs protected literals
 * (strings, chars, raw template strings, comments) so formatting rules
 * never mutate text inside quotes, backticks, or comments.
 */
function splitLineSegments(line: string, startState: LineScanState): { segments: Segment[]; endState: LineScanState } {
  const segments: Segment[] = [];
  let inRaw = startState.inRawString;
  let inBlock = startState.inBlockComment;
  let buf = "";
  let mode: "code" | "protected" = inRaw || inBlock ? "protected" : "code";

  const flush = () => {
    if (buf.length > 0) {
      segments.push({ kind: mode, text: buf });
      buf = "";
    }
  };

  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1] ?? "";

    if (inRaw) {
      buf += ch;
      if (ch === "`") {
        inRaw = false;
        flush();
        mode = "code";
      }
      i++;
      continue;
    }

    if (inBlock) {
      if (ch === "*" && next === "/") {
        buf += "*/";
        inBlock = false;
        flush();
        mode = "code";
        i += 2;
        continue;
      }
      buf += ch;
      i++;
      continue;
    }

    if (ch === "/" && next === "/") {
      flush();
      segments.push({ kind: "protected", text: line.slice(i) });
      return { segments, endState: { inRawString: false, inBlockComment: false } };
    }

    if (ch === "/" && next === "*") {
      flush();
      mode = "protected";
      buf = "/*";
      inBlock = true;
      i += 2;
      continue;
    }

    if (ch === "`") {
      flush();
      mode = "protected";
      buf = "`";
      inRaw = true;
      i++;
      continue;
    }

    if (ch === '"') {
      flush();
      let s = '"';
      i++;
      let braceDepth = 0;
      while (i < line.length) {
        const c = line[i]!;
        if (c === "\\" && i + 1 < line.length) {
          s += c + line[i + 1]!;
          i += 2;
          continue;
        }
        if (c === "$" && line[i + 1] === "{" && braceDepth === 0) {
          s += "${";
          i += 2;
          braceDepth = 1;
          continue;
        }
        if (braceDepth > 0) {
          if (c === '"') {
            s += c;
            i++;
            while (i < line.length && line[i] !== '"') {
              if (line[i] === "\\" && i + 1 < line.length) {
                s += line[i]! + line[i + 1]!;
                i += 2;
              } else {
                s += line[i]!;
                i++;
              }
            }
            if (i < line.length) {
              s += line[i]!;
              i++;
            }
            continue;
          }
          if (c === "{") braceDepth++;
          else if (c === "}") braceDepth--;
          s += c;
          i++;
          continue;
        }
        s += c;
        i++;
        if (c === '"') break;
      }
      segments.push({ kind: "protected", text: s });
      mode = "code";
      continue;
    }

    if (ch === "'") {
      flush();
      let s = "'";
      i++;
      while (i < line.length) {
        const c = line[i]!;
        if (c === "\\" && i + 1 < line.length) {
          s += c + line[i + 1]!;
          i += 2;
          continue;
        }
        s += c;
        i++;
        if (c === "'") break;
      }
      segments.push({ kind: "protected", text: s });
      mode = "code";
      continue;
    }

    buf += ch;
    i++;
  }

  flush();
  return { segments, endState: { inRawString: inRaw, inBlockComment: inBlock } };
}

function scanLineMetrics(segments: Segment[], endState: LineScanState): LineMetrics {
  let leadingClose = 0;
  let seenNonClose = false;
  let netDelta = 0;

  for (const seg of segments) {
    if (seg.kind === "protected") {
      if (seg.text.trim().length > 0) seenNonClose = true;
      continue;
    }
    for (let i = 0; i < seg.text.length; i++) {
      const ch = seg.text[i]!;
      if (ch === " " || ch === "\t") continue;
      if (ch === "}" || ch === ")" || ch === "]") {
        if (!seenNonClose) leadingClose++;
        netDelta--;
      } else if (ch === "{" || ch === "(" || ch === "[") {
        seenNonClose = true;
        netDelta++;
      } else {
        seenNonClose = true;
      }
    }
  }

  return { leadingClose, netDelta, endState };
}

/**
 * Replaces protected segments with opaque placeholders, applies code-only transforms,
 * and restores protected segments verbatim.
 */
function withPlaceholders(
  segments: Segment[],
  transform: (masked: string, placeholders: string[]) => string
): string {
  const placeholders: string[] = [];
  let masked = "";
  for (const seg of segments) {
    if (seg.kind === "protected") {
      const idx = placeholders.length;
      placeholders.push(seg.text);
      masked += `\uE000${idx}\uE001`;
    } else {
      masked += seg.text;
    }
  }
  const out = transform(masked, placeholders);
  return out.replace(/\uE000(\d+)\uE001/g, (_, idxStr) => placeholders[Number(idxStr)] ?? "");
}

function stripControlFlowParens(code: string): string {
  const kwRe = /\b(if|while|for|match)\s*\(/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = kwRe.exec(code)) !== null) {
    const kw = m[1]!;
    const openIdx = m.index + m[0].length - 1;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < code.length; i++) {
      if (code[i] === "(") depth++;
      else if (code[i] === ")") {
        depth--;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx === -1) continue;
    const after = code.slice(closeIdx + 1);
    if (!/^\s*\{/.test(after)) continue;
    const inner = code.slice(openIdx + 1, closeIdx).trim();
    // Keep parens if inner ends with a struct literal or contains top-level `{`
    if (inner.includes("{")) continue;
    out += code.slice(last, m.index) + `${kw} ${inner}`;
    last = closeIdx + 1;
    kwRe.lastIndex = last;
  }
  out += code.slice(last);
  return out;
}

/**
 * Normalizes Prettier-style horizontal spacing in code segments only,
 * and canonicalizes `function` -> `fn`.
 */
function normalizeCodeSpacing(segments: Segment[]): string {
  return withPlaceholders(segments, (combined, placeholders) => {
    // Canonicalize `function` declaration keyword to `fn`
    combined = combined.replace(/\bfunction\b/g, "fn");

    // Strip redundant outer parens on `if (...) {`, `while (...) {`, `for (...) {`, `match (...) {`
    combined = stripControlFlowParens(combined);

    // Collapse runs of internal spaces/tabs
    combined = combined.replace(/[ \t]+/g, " ");

    // Space after commas, never before
    combined = combined.replace(/ *, */g, ", ");

    // No space before semicolons
    combined = combined.replace(/ +;/g, ";");

    // Single space after control-flow keywords before '('
    combined = combined.replace(/\b(if|while|for|match)\(/g, "$1 (");

    // Normalize '} else {' and '} else if'
    combined = combined.replace(/\} *else *\{/g, "} else {");
    combined = combined.replace(/\} *else *if\b/g, "} else if");

    // Space around binary/compound operators
    combined = combined.replace(
      / *(\?\?|&&|\|\||==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<=|>>=) */g,
      " $1 "
    );

    // Space around single `=`
    combined = combined.replace(/([^=!<>+\-*/%&|^]) *= *([^=>])/g, "$1 = $2");

    // Space after `:` in type annotations and object fields (not `::`)
    combined = combined.replace(/([^:]): *([^:\s])/g, "$1: $2");

    // Ensure single space before `{` when preceded by `)`, identifier, or `]`
    combined = combined.replace(/([a-zA-Z0-9_)\]])\{/g, "$1 {");

    // Prettier-style interior spaces for non-empty single-line `{ ... }`
    combined = combined.replace(/\{([^\s}])/g, "{ $1");
    combined = combined.replace(/([^\s{])\}/g, "$1 }");

    // Trim spaces right inside `(` and `)`
    combined = combined.replace(/\( +/g, "(");
    combined = combined.replace(/ +\)/g, ")");

    // Ensure single space before trailing `//` comment
    combined = combined.replace(/([^\s])(\uE000\d+\uE001)/g, (m, before, ph) => {
      const idx = Number(ph.slice(1, -1));
      const orig = placeholders[idx] ?? "";
      if (orig.startsWith("//")) return `${before} ${ph}`;
      return m;
    });

    return combined.trim();
  });
}

/**
 * Expands squished single-line blocks (e.g. `if (x) { return y; }` or `fn f() { a(); b(); }`)
 * and wraps long single-line struct/json literals (> MAX_LINE_LEN) onto multiple lines.
 * Only operates on lines that do not cross raw-string or block-comment boundaries.
 */
function expandSquishedLine(line: string, currentIndent: number): string[] {
  const { segments, endState } = splitLineSegments(line, { inRawString: false, inBlockComment: false });
  if (endState.inRawString || endState.inBlockComment) {
    return [line];
  }

  // Mask protected literals so brace/semicolon/comma scanning is 100% exact
  const placeholders: string[] = [];
  let masked = "";
  let trailingComment = "";
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx]!;
    if (seg.kind === "protected") {
      if (sIdx === segments.length - 1 && seg.text.startsWith("//")) {
        trailingComment = seg.text;
        continue;
      }
      const idx = placeholders.length;
      placeholders.push(seg.text);
      masked += `\uE000${idx}\uE001`;
    } else {
      masked += seg.text;
    }
  }
  const unmask = (s: string) =>
    s.replace(/\uE000(\d+)\uE001/g, (_, idxStr) => placeholders[Number(idxStr)] ?? "");

  masked = masked.trim();

  // 1. Expand squished single-line statement blocks `{ stmt1; stmt2; }`
  // Find first `{` whose matching `}` is on the same line and whose interior contains `;`
  const firstOpen = masked.indexOf("{");
  if (firstOpen !== -1) {
    let depth = 0;
    let matchClose = -1;
    let hasSemiAtDepth1 = false;
    for (let i = firstOpen; i < masked.length; i++) {
      const ch = masked[i]!;
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          matchClose = i;
          break;
        }
      } else if (ch === ";" && depth === 1) {
        hasSemiAtDepth1 = true;
      }
    }

    if (matchClose !== -1 && hasSemiAtDepth1) {
      const prefix = masked.slice(0, firstOpen + 1).trimEnd();
      const inner = masked.slice(firstOpen + 1, matchClose).trim();
      const suffix = masked.slice(matchClose).trim(); // starts with `}` (may have `else { ... }`)

      // Split top-level statements inside `{ ... }` by `;` at depth 0
      const stmts: string[] = [];
      let cur = "";
      let d = 0;
      let pDepth = 0;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i]!;
        if (ch === "{") d++;
        else if (ch === "}") d--;
        else if (ch === "(") pDepth++;
        else if (ch === ")") pDepth--;
        cur += ch;
        if (ch === ";" && d === 0 && pDepth === 0) {
          const st = cur.trim();
          if (st.length > 0) stmts.push(st);
          cur = "";
        }
      }
      if (cur.trim().length > 0) stmts.push(cur.trim());

      const expanded: string[] = [unmask(prefix)];
      for (const st of stmts) {
        for (const sub of expandSquishedLine(unmask(st), currentIndent + 1)) {
          expanded.push(sub);
        }
      }
      // Handle `} else { ... }` suffix recursively if it also contains a squished block
      const suffixUnmasked = unmask(suffix) + (trailingComment ? ` ${trailingComment}` : "");
      if (suffix.length > 1 && suffix.includes("{")) {
        for (const sub of expandSquishedLine(suffixUnmasked, currentIndent)) {
          expanded.push(sub);
        }
      } else {
        expanded.push(suffixUnmasked);
      }
      return expanded;
    }

    // 2. Wrap long single-line struct / json literals (> MAX_LINE_LEN)
    const renderedLen = currentIndent * 4 + line.length;
    if (matchClose !== -1 && !hasSemiAtDepth1 && renderedLen > MAX_LINE_LEN) {
      const inner = masked.slice(firstOpen + 1, matchClose).trim();
      // Split fields by top-level comma inside `{ ... }`
      const fields: string[] = [];
      let cur = "";
      let d = 0;
      let pDepth = 0;
      let bDepth = 0;
      for (let i = 0; i < inner.length; i++) {
        const ch = inner[i]!;
        if (ch === "{") d++;
        else if (ch === "}") d--;
        else if (ch === "(") pDepth++;
        else if (ch === ")") pDepth--;
        else if (ch === "[") bDepth++;
        else if (ch === "]") bDepth--;
        if (ch === "," && d === 0 && pDepth === 0 && bDepth === 0) {
          const f = cur.trim();
          if (f.length > 0) fields.push(f);
          cur = "";
        } else {
          cur += ch;
        }
      }
      if (cur.trim().length > 0) fields.push(cur.trim());

      if (fields.length >= 2) {
        const prefix = masked.slice(0, firstOpen + 1).trimEnd();
        const suffix = masked.slice(matchClose).trim();
        const out: string[] = [unmask(prefix)];
        for (let fi = 0; fi < fields.length; fi++) {
          const comma = fi < fields.length - 1 ? "," : "";
          out.push(unmask(fields[fi]!) + comma);
        }
        out.push(unmask(suffix) + (trailingComment ? ` ${trailingComment}` : ""));
        return out;
      }
    }
  }

  return [line];
}

function isBlockDeclStart(trimmed: string): boolean {
  return /^(pub\s+)?(fn|function|struct|enum|union|impl|isolate|test)\b/.test(trimmed);
}

/**
 * Formats Tide source code deterministically with 4-space indentation,
 * canonical `fn` keywords, un-squished blocks, wrapped long struct/json literals,
 * clean blank lines between declarations/methods, and Prettier-style spacing,
 * while preserving all comments and multiline raw template strings verbatim.
 * Throws ParseError if source has syntax errors (refuses to corrupt invalid code).
 */
export function formatTideSource(source: string): string {
  // Ensure source is syntactically valid before formatting
  parseSource(source);

  const rawLines = source.replace(/\r\n/g, "\n").split("\n");

  // Pass 1: expand squished single-line blocks and long single-line literals
  const expandedLines: { text: string; isRawContinuation: boolean }[] = [];
  let pass1State: LineScanState = { inRawString: false, inBlockComment: false };
  let pass1Indent = 0;

  for (const raw of rawLines) {
    if (pass1State.inRawString) {
      expandedLines.push({ text: raw, isRawContinuation: true });
      const { segments, endState } = splitLineSegments(raw, pass1State);
      const { netDelta } = scanLineMetrics(segments, endState);
      pass1Indent = Math.max(0, pass1Indent + netDelta);
      pass1State = endState;
      continue;
    }

    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      expandedLines.push({ text: "", isRawContinuation: false });
      continue;
    }

    const { segments, endState } = splitLineSegments(trimmed, pass1State);
    if (pass1State.inBlockComment || endState.inRawString || endState.inBlockComment) {
      expandedLines.push({ text: trimmed, isRawContinuation: false });
      const { netDelta } = scanLineMetrics(segments, endState);
      pass1Indent = Math.max(0, pass1Indent + netDelta);
      pass1State = endState;
      continue;
    }

    const normalized = normalizeCodeSpacing(segments);
    const pieces = expandSquishedLine(normalized, pass1Indent);
    for (const p of pieces) {
      expandedLines.push({ text: p, isRawContinuation: false });
      const pScan = splitLineSegments(p, { inRawString: false, inBlockComment: false });
      const { netDelta } = scanLineMetrics(pScan.segments, pScan.endState);
      pass1Indent = Math.max(0, pass1Indent + netDelta);
    }
  }

  // Pass 2: indent cleanly + insert breathing room between declarations & methods
  const out: string[] = [];
  let indent = 0;
  let consecutiveBlanks = 0;
  let state: LineScanState = { inRawString: false, inBlockComment: false };

  for (const entry of expandedLines) {
    if (entry.isRawContinuation || state.inRawString) {
      out.push(entry.text);
      const { segments, endState } = splitLineSegments(entry.text, state);
      const { netDelta } = scanLineMetrics(segments, endState);
      indent = Math.max(0, indent + netDelta);
      state = endState;
      consecutiveBlanks = 0;
      continue;
    }

    const trimmed = entry.text.trim();
    if (trimmed.length === 0) {
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1 && out.length > 0) {
        out.push("");
      }
      continue;
    }

    const { segments, endState } = splitLineSegments(trimmed, state);
    const { leadingClose, netDelta } = scanLineMetrics(segments, endState);
    const lineIndent = Math.max(0, indent - leadingClose);
    const normalized = state.inBlockComment ? trimmed : normalizeCodeSpacing(segments);

    // Ensure a blank line after `}` before a new top-level decl or `impl` method
    if (
      out.length > 0 &&
      out[out.length - 1] !== "" &&
      (lineIndent === 0 || lineIndent === 1) &&
      isBlockDeclStart(normalized)
    ) {
      const prevTrimmed = out[out.length - 1]!.trim();
      if (prevTrimmed === "}" || prevTrimmed.startsWith("import ") || prevTrimmed.endsWith(";")) {
        out.push("");
      }
    }

    consecutiveBlanks = 0;
    out.push("    ".repeat(lineIndent) + normalized);
    indent = Math.max(0, indent + netDelta);
    state = endState;
  }

  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  const result = out.join("\n") + "\n";

  // Safety net: guarantee formatted output is valid Tide syntax
  parseSource(result);
  return result;
}
