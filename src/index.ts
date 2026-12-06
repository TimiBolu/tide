import { parseSource } from "./parser";
import { loadProgramFromFile } from "./loader";
import { monomorphizeProgram } from "./monomorph";
import { verifyProgram } from "./verifier";
import { emitOdin } from "./emitter";
import {
  interpretProgram,
  runProgramTests,
  type InterpretOptions,
  type InterpretResult,
  type TestRunResult,
} from "./interpreter";
import type { Program } from "./ast";

export * from "./ast";
export { tokenize, LexError } from "./lexer";
export { parseSource, ParseError } from "./parser";
export { loadProgramFromFile, LoadError } from "./loader";
export { monomorphizeProgram } from "./monomorph";
export {
  verifyProgram,
  verifyProgramCollect,
  VerificationError,
  MultiVerificationError,
} from "./verifier";
export { emitOdin } from "./emitter";
export { interpretProgram, runProgramTests, RuntimeError } from "./interpreter";
export { formatDiagnostic } from "./diagnostics";
export { formatTideSource } from "./formatter";
export {
  initProject,
  addDependency,
  installDependencies,
  auditProject,
  findProjectRoot,
  readManifest,
  readLockfile,
  resolvePackageImport,
  collectPackageOdinCollections,
  detectProgramCapabilities,
  hashDirectory,
  getGlobalStoreDir,
  PackageError,
  CapabilityError,
  ALL_CAPABILITIES,
} from "./pkg";
export type {
  TideManifest,
  TideLockfile,
  LockEntry,
  PackageCapability,
  DependencySpec,
  AuditRow,
} from "./pkg";
export type { InterpretOptions, InterpretResult, TestRunResult } from "./interpreter";

export interface CompileResult {
  ast: Program;
  odin: string;
}

/**
 * Compile Tide source text:
 * Source (.tide) -> Lex/Parse -> Static Safety Verifier (TCB) -> Odin Emitter
 */
export function compileTide(source: string): CompileResult {
  const ast = monomorphizeProgram(parseSource(source));
  verifyProgram(ast);
  const odin = emitOdin(ast);
  return { ast, odin };
}

/**
 * Compile a Tide entry file with full multi-file `import "..."` resolution.
 */
export function compileTideFile(entryPath: string): CompileResult {
  const ast = monomorphizeProgram(loadProgramFromFile(entryPath));
  verifyProgram(ast);
  const odin = emitOdin(ast);
  return { ast, odin };
}

/**
 * Verify and execute Tide source text in the reference AST interpreter.
 */
export function runTide(source: string, opts?: InterpretOptions): InterpretResult {
  const { ast } = compileTide(source);
  return interpretProgram(ast, opts);
}

/**
 * Load, verify, and execute a multi-file Tide program in the reference AST interpreter.
 */
export function runTideFile(entryPath: string, opts?: InterpretOptions): InterpretResult {
  const { ast } = compileTideFile(entryPath);
  return interpretProgram(ast, opts);
}

/**
 * Load, verify, and run all `test "..."` blocks in a Tide file.
 */
export function runTideTestsFile(
  entryPath: string,
  opts?: InterpretOptions
): TestRunResult[] {
  const ast = monomorphizeProgram(loadProgramFromFile(entryPath));
  verifyProgram(ast);
  return runProgramTests(ast, opts);
}
