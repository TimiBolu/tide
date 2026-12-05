import { parseSource } from "./parser";

// ============================================================================
// Tide Source Formatter (Comment-Preserving, Deterministic, 4-Space Indent)
// ============================================================================

/**
 * Counts net brace delta on a single line while ignoring strings, chars, and comments.
 */
function countBraces(line: string): { leadingClose: number; netDelta: number } {
  let leadingClose = 0;
  let seenNonClose = false;
  let netDelta = 0;
  let inStr = false;
  let inChar = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1] ?? "";

    if (!inStr && !inChar && ch === "/" && next === "/") {
      break; // rest is line comment
    }
    if (!inChar && ch === '"' && line[i - 1] !== "\\") {
      inStr = !inStr;
      seenNonClose = true;
      continue;
    }
    if (!inStr && ch === "'" && line[i - 1] !== "\\") {
      inChar = !inChar;
      seenNonClose = true;
      continue;
    }
    if (inStr || inChar) continue;

    if (ch === " " || ch === "\t") continue;

    if (ch === "}") {
      if (!seenNonClose) leadingClose++;
      netDelta--;
    } else if (ch === "{") {
      seenNonClose = true;
      netDelta++;
    } else {
      seenNonClose = true;
    }
  }

  return { leadingClose, netDelta };
}

/**
 * Formats Tide source code deterministically with 4-space indentation,
 * preserving all comments and collapsing redundant blank lines.
 * Throws ParseError if source has syntax errors (refuses to corrupt invalid code).
 */
export function formatTideSource(source: string): string {
  // Ensure source is syntactically valid before formatting
  parseSource(source);

  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let indent = 0;
  let consecutiveBlanks = 0;

  for (const raw of rawLines) {
    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      consecutiveBlanks++;
      if (consecutiveBlanks <= 1 && out.length > 0) {
        out.push("");
      }
      continue;
    }
    consecutiveBlanks = 0;

    const { leadingClose, netDelta } = countBraces(trimmed);
    const lineIndent = Math.max(0, indent - leadingClose);
    out.push("    ".repeat(lineIndent) + trimmed);
    indent = Math.max(0, indent + netDelta);
  }

  // Trim trailing blank lines and end with a single newline
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return out.join("\n") + "\n";
}
