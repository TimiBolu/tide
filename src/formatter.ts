import { parseSource } from "./parser";

// ============================================================================
// Tide v2.0 Source Formatter (Prettier-style, Multiline-String & Comment Safe)
// ============================================================================

interface LineScanState {
  inRawString: boolean;
  inBlockComment: boolean;
}

interface LineMetrics {
  leadingClose: number;
  netDelta: number;
  endState: LineScanState;
}

/**
 * Splits a single non-raw-string line into code segments vs protected literals
 * (strings, chars, raw strings, comments) so spacing normalization never
 * touches anything inside quotes, backticks, or comments.
 */
interface Segment {
  kind: "code" | "protected";
  text: string;
}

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

    // Line comment: rest of line is protected
    if (ch === "/" && next === "/") {
      flush();
      segments.push({ kind: "protected", text: line.slice(i) });
      return { segments, endState: { inRawString: false, inBlockComment: false } };
    }

    // Block comment start
    if (ch === "/" && next === "*") {
      flush();
      mode = "protected";
      buf = "/*";
      inBlock = true;
      i += 2;
      continue;
    }

    // Raw backtick string start
    if (ch === "`") {
      flush();
      mode = "protected";
      buf = "`";
      inRaw = true;
      i++;
      continue;
    }

    // Double-quoted string (with nested ${...} quotes handled)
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

    // Char literal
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

/**
 * Counts net indentation delta ({} and multiline ()) on code segments only.
 */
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
 * Normalizes Prettier-style horizontal whitespace in code segments only,
 * leaving protected segments (strings, raw strings, chars, comments) untouched.
 */
function normalizeCodeSpacing(segments: Segment[]): string {
  // Replace protected segments with unique placeholders so regexes work across token boundaries
  const placeholders: string[] = [];
  let combined = "";
  for (const seg of segments) {
    if (seg.kind === "protected") {
      const idx = placeholders.length;
      placeholders.push(seg.text);
      combined += `\uE000${idx}\uE001`;
    } else {
      combined += seg.text;
    }
  }

  // Collapse runs of internal spaces/tabs to a single space
  combined = combined.replace(/[ \t]+/g, " ");

  // Space after commas, never before
  combined = combined.replace(/ *, */g, ", ");
  combined = combined.replace(/, (\uE000\d+\uE001)/g, ", $1");

  // No space before semicolons
  combined = combined.replace(/ +;/g, ";");

  // Single space after control-flow keywords before '('
  combined = combined.replace(/\b(if|while|for|match)\(/g, "$1 (");

  // Normalize '} else {' and '} else if ('
  combined = combined.replace(/\} *else *\{/g, "} else {");
  combined = combined.replace(/\} *else *if *\(/g, "} else if (");

  // Space around `??`, `&&`, `||`, `==`, `!=`, `<=`, `>=`, `+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=`
  combined = combined.replace(/ *(\?\?|&&|\|\||==|!=|<=|>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|<<=|>>=) */g, " $1 ");

  // Space around single `=` (not part of ==, !=, <=, >=, +=, -=, *=, /=, %=, &=, |=, ^=, <<=, >>=, =>)
  combined = combined.replace(/([^=!<>+\-*/%&|^]) *= *([^=>])/g, "$1 = $2");

  // Space after `:` in type annotations and object fields (but not `::`)
  combined = combined.replace(/([^:]): *([^:\s])/g, "$1: $2");

  // Ensure single space before `{` when preceded by `)`, identifier, or `]` (except `json{` -> `json {`)
  combined = combined.replace(/([a-zA-Z0-9_)\]])\{/g, "$1 {");

  // Prettier-style interior spaces for non-empty single-line `{ ... }`
  combined = combined.replace(/\{([^\s}])/g, "{ $1");
  combined = combined.replace(/([^\s{])\}/g, "$1 }");

  // Trim spaces right inside `(` and `)`
  combined = combined.replace(/\( +/g, "(");
  combined = combined.replace(/ +\)/g, ")");

  // Ensure single space before trailing `//` comment placeholder
  combined = combined.replace(/([^\s])(\uE000\d+\uE001)/g, (m, before, ph) => {
    const idx = Number(ph.slice(1, -1));
    const orig = placeholders[idx] ?? "";
    if (orig.startsWith("//")) return `${before} ${ph}`;
    return m;
  });

  // Restore protected segments verbatim
  combined = combined.replace(/\uE000(\d+)\uE001/g, (_, idxStr) => placeholders[Number(idxStr)] ?? "");

  return combined.trimEnd();
}

/**
 * Formats Tide source code deterministically with 4-space indentation and
 * Prettier-style horizontal spacing while preserving all comments and
 * multiline raw backtick strings verbatim.
 * Throws ParseError if source has syntax errors (refuses to corrupt invalid code).
 */
export function formatTideSource(source: string): string {
  // Ensure source is syntactically valid before formatting
  parseSource(source);

  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let indent = 0;
  let consecutiveBlanks = 0;
  let state: LineScanState = { inRawString: false, inBlockComment: false };

  for (const raw of rawLines) {
    // Inside a multiline raw backtick string: preserve line verbatim!
    if (state.inRawString) {
      out.push(raw);
      const { segments, endState } = splitLineSegments(raw, state);
      const { netDelta } = scanLineMetrics(segments, endState);
      indent = Math.max(0, indent + netDelta);
      state = endState;
      consecutiveBlanks = 0;
      continue;
    }

    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1 && out.length > 0) {
        out.push("");
      }
      continue;
    }
    consecutiveBlanks = 0;

    const { segments, endState } = splitLineSegments(trimmed, state);
    const { leadingClose, netDelta } = scanLineMetrics(segments, endState);
    const lineIndent = Math.max(0, indent - leadingClose);
    const normalized = state.inBlockComment ? trimmed : normalizeCodeSpacing(segments);
    out.push("    ".repeat(lineIndent) + normalized);
    indent = Math.max(0, indent + netDelta);
    state = endState;
  }

  // Trim trailing blank lines and end with a single newline
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return out.join("\n") + "\n";
}
