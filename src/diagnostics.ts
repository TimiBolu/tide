import * as fs from "node:fs";
import * as path from "node:path";
import type { Span } from "./ast";
import { LexError } from "./lexer";
import { ParseError } from "./parser";
import { MultiVerificationError, VerificationError } from "./verifier";

/**
 * Formats a compiler error with source-line context and caret pointer, e.g.:
 *
 *   error[INV-2]: Cannot mutate immutable binding 'x'
 *    --> examples/bad.tide:4:5
 *     |
 *   4 |     x = 20;
 *     |     ^
 */
export function formatDiagnostic(
  err: unknown,
  source?: string,
  filePath?: string
): string {
  if (err instanceof MultiVerificationError) {
    const formatted = err.errors.map((e) => formatDiagnostic(e, source, filePath));
    formatted.push(`error: aborting due to ${err.errors.length} previous errors`);
    return formatted.join("\n\n");
  }

  let code = "ERROR";
  let message = err instanceof Error ? err.message : String(err);
  let span: Span | undefined;

  if (err instanceof VerificationError) {
    code = err.invariant;
    span = err.span;
    // Strip the leading `[CODE line:col] ` prefix for cleaner display
    message = err.message.replace(/^\[[^\]]+\]\s*/, "");
  } else if (err instanceof ParseError) {
    code = "PARSE";
    span = err.span;
    message = err.message.replace(/^\[[^\]]+\]\s*/, "");
  } else if (err instanceof LexError) {
    code = "LEX";
    span = err.span;
    message = err.message.replace(/^\[[^\]]+\]\s*/, "");
  }

  const lines: string[] = [`error[${code}]: ${message}`];

  const effectiveFile = span?.file ?? filePath;
  let effectiveSource = source;
  if (span?.file && span.file !== filePath && fs.existsSync(span.file)) {
    try {
      effectiveSource = fs.readFileSync(span.file, "utf8");
    } catch {
      // keep fallback source
    }
  }
  const displayFile =
    effectiveFile && path.isAbsolute(effectiveFile)
      ? path.relative(process.cwd(), effectiveFile) || effectiveFile
      : effectiveFile;

  if (span && effectiveSource !== undefined) {
    const srcLines = effectiveSource.split("\n");
    const lineText = srcLines[span.line - 1];
    if (lineText !== undefined) {
      const gutterWidth = String(span.line).length;
      const pad = " ".repeat(gutterWidth);
      const loc = displayFile ? `${displayFile}:${span.line}:${span.col}` : `${span.line}:${span.col}`;
      const caretOffset = Math.max(0, span.col - 1);

      lines.push(`${pad}--> ${loc}`);
      lines.push(`${pad} |`);
      lines.push(`${span.line} | ${lineText}`);
      lines.push(`${pad} | ${" ".repeat(caretOffset)}^`);
    }
  } else if (displayFile && span) {
    lines.push(` --> ${displayFile}:${span.line}:${span.col}`);
  }

  return lines.join("\n");
}
