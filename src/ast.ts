// ============================================================================
// Tide — Abstract Syntax Tree (Strictly Typed IR)
// ============================================================================

export interface Span {
  line: number;
  col: number;
  file?: string;
}

export type IntType =
  | "int"
  | "i8"
  | "i16"
  | "i32"
  | "i64"
  | "u8"
  | "u16"
  | "u32"
  | "u64";

export type FloatType = "f32" | "f64";

export type NumericType = IntType | FloatType;

export type PrimitiveType = NumericType | "bool" | "string" | "Json";

export const INT_TYPES = new Set<string>([
  "int",
  "i8",
  "i16",
  "i32",
  "i64",
  "u8",
  "u16",
  "u32",
  "u64",
]);

export const FLOAT_TYPES = new Set<string>(["f32", "f64"]);

export const PRIMITIVE_TYPES = new Set<string>([
  ...INT_TYPES,
  ...FLOAT_TYPES,
  "bool",
  "string",
  "Json",
]);

export type ArraySize = number | string; // literal int or const identifier

export type ValueType =
  | { kind: "prim"; name: PrimitiveType }
  | { kind: "named"; name: string; typeArgs?: ValueType[] }
  | { kind: "handle"; isolate: string }
  | { kind: "array"; size: ArraySize; elem: ValueType }
  | { kind: "fn"; params: ValueType[]; returnType: ReturnType };

export type TideType =
  | ValueType
  | { kind: "slice"; elem: ValueType }
  | { kind: "list"; elem: ValueType }
  | { kind: "map"; key: ValueType; value: ValueType }
  | { kind: "arena" };

export type ReturnType =
  | { kind: "void" }
  | TideType; // Verifier enforces INV-1 (rejects slices in return position)

export type ParamType =
  | { kind: "value"; type: TideType }
  | { kind: "ref"; mut: boolean; type: TideType };

// ============================================================================
// Top-level Declarations
// ============================================================================

export interface ImportDecl {
  path: string;
  alias?: string;
  span?: Span;
}

export interface TypeAliasDecl {
  name: string;
  typeParams?: string[];
  target: TideType; // Verifier enforces INV-1 (must be ValueType)
  exported?: boolean;
  span?: Span;
}

export interface ConstDecl {
  name: string;
  type: TideType; // Verifier enforces INV-1 (must be ValueType)
  value: Expr;
  exported?: boolean;
  span?: Span;
}

export interface FieldDecl {
  name: string;
  type: TideType; // Verifier enforces INV-1 (rejects slices in struct fields)
  defaultValue?: Expr;
  span?: Span;
}

// A field of an isolate's state. It has a name and a type, and no default.
export interface StructField {
  name: string;
  type: TideType;
  span?: Span;
}

export interface StructDecl {
  name: string;
  typeParams?: string[];
  typeBounds?: Record<string, string[]>;
  fields: FieldDecl[];
  embeds?: { name: string; span?: Span }[];
  exported?: boolean;
  span?: Span;
}

export interface EnumDecl {
  name: string;
  variants: { name: string; span?: Span }[];
  exported?: boolean;
  span?: Span;
}

export interface VariantDecl {
  name: string;
  payload?: TideType; // Verifier enforces INV-1 (rejects slices in union payloads)
  span?: Span;
}

export interface UnionDecl {
  name: string;
  typeParams?: string[];
  typeBounds?: Record<string, string[]>;
  variants: VariantDecl[];
  exported?: boolean;
  span?: Span;
}

export interface ParamDecl {
  name: string;
  type: ParamType;
  span?: Span;
}

export interface ExternFuncDecl {
  name: string;        // Local Tide name (or alias if `as` was used)
  odinPkg?: string;    // Optional Odin package path, e.g. "core:math"
  odinName?: string;   // Original symbol name in Odin package (defaults to `name`)
  params: ParamDecl[];
  returnType: ReturnType;
  exported?: boolean;
  span?: Span;
}

export interface FuncDecl {
  name: string;
  typeParams?: string[];
  typeBounds?: Record<string, string[]>;
  params: ParamDecl[];
  returnType: ReturnType;
  body: Stmt[];
  exported?: boolean;
  // Set on a method of an `impl` block: the type the method belongs to.
  // The loader keeps such a function under its type's name in a module
  // imported with an alias, because method calls look it up by type.
  implFor?: string;
  span?: Span;
}

export interface TraitMethodSig {
  name: string;
  params: ParamDecl[];
  returnType: ReturnType;
  span?: Span;
}

export interface TraitDecl {
  name: string;
  methods: TraitMethodSig[];
  exported?: boolean;
  span?: Span;
}

export interface TraitImplDecl {
  traitName: string;
  targetType: string;
  // The type parameters of the target, as in `impl<T> Show for Box<T>`.
  // `Self` in the trait stands for the target with these arguments.
  targetTypeArgs?: string[];
  span?: Span;
}

export interface TestDecl {
  name: string;
  body: Stmt[];
  span?: Span;
}

export interface IsolateDecl {
  name: string;
  fields: StructField[];
  initBody?: Stmt[];
  msgParam?: string;
  msgType?: ValueType;
  onBody?: Stmt[];
  timerParam?: string;
  timerBody?: Stmt[];
  exported?: boolean;
  span?: Span;
}

export interface Program {
  imports?: ImportDecl[];
  consts?: ConstDecl[];
  typeAliases?: TypeAliasDecl[];
  structs: StructDecl[];
  enums?: EnumDecl[];
  unions?: UnionDecl[];
  traits?: TraitDecl[];
  traitImpls?: TraitImplDecl[];
  isolates?: IsolateDecl[];
  externs?: ExternFuncDecl[];
  functions: FuncDecl[];
  tests?: TestDecl[];
}

// ============================================================================
// Statements
// ============================================================================

export type AssignOp =
  | "="
  | "+="
  | "-="
  | "*="
  | "/="
  | "%="
  | "&="
  | "|="
  | "^="
  | "<<="
  | ">>=";

export type LValue =
  | { kind: "var"; name: string; typeArgs?: ValueType[]; span?: Span }
  | { kind: "field"; target: LValue; field: string; span?: Span }
  | { kind: "index"; target: LValue; index: Expr; span?: Span };

export type MatchLiteral =
  | { kind: "int"; value: number; raw?: string }
  | { kind: "char"; value: number; raw: string }
  | { kind: "string"; value: string }
  | { kind: "bool"; value: boolean };

export interface MatchArm {
  kind: "case" | "default";
  variant?: string;
  binding?: string;
  literal?: MatchLiteral;
  guard?: Expr;
  body: Stmt[];
  span?: Span;
}

export type Stmt =
  | {
      kind: "var";
      mutable: boolean;
      name: string;
      type?: TideType; // Optional: inferred from init when omitted
      init: Expr;
      span?: Span;
    }
  | {
      kind: "assign";
      op?: AssignOp; // defaults to "="
      target: LValue;
      value: Expr;
      span?: Span;
    }
  | {
      kind: "if";
      cond: Expr;
      thenBranch: Stmt[];
      elseBranch?: Stmt[];
      span?: Span;
    }
  | {
      kind: "while";
      cond: Expr;
      body: Stmt[];
      span?: Span;
    }
  | {
      kind: "for";
      init: Extract<Stmt, { kind: "var" }>;
      cond: Expr;
      step: Extract<Stmt, { kind: "assign" }>;
      body: Stmt[];
      span?: Span;
    }
  | {
      kind: "for_of";
      parallel?: boolean;
      indexVar?: string;
      itemVar: string;
      iterable: Expr;
      body: Stmt[];
      span?: Span;
    }
  | {
      kind: "parallel";
      tasks: Extract<Expr, { kind: "call" }>[];
      span?: Span;
    }
  | {
      kind: "match";
      subject: Expr;
      arms: MatchArm[];
      span?: Span;
    }
  | {
      kind: "arena";
      name: string;
      sizeBytes?: number; // default 65536
      reclaimable?: boolean; // true for `pool name { ... }` (reclaimable heap allocator)
      body: Stmt[];
      span?: Span;
    }
  | {
      kind: "defer";
      body: Stmt[];
      span?: Span;
    }
  | {
      kind: "break";
      span?: Span;
    }
  | {
      kind: "continue";
      span?: Span;
    }
  | {
      kind: "return";
      value?: Expr;
      span?: Span;
    }
  | {
      kind: "discard";
      expr: Expr;
      span?: Span;
    }
  | {
      kind: "expr";
      expr: Expr;
      span?: Span;
    };

// ============================================================================
// Expressions
// ============================================================================

export type BinaryOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "&&"
  | "||";

export type UnaryOp = "-" | "!" | "~";

export type Expr =
  // `raw` is the literal in decimal, with its sign in a match pattern. It is
  // set only when `value`, a 64-bit float, cannot hold the literal exactly.
  | { kind: "int"; value: number; raw?: string; span?: Span }
  | { kind: "float"; value: number; raw?: string; span?: Span }
  | { kind: "char"; value: number; raw: string; span?: Span }
  | { kind: "string"; value: string; span?: Span }
  | { kind: "interp"; parts: (string | Expr)[]; span?: Span }
  | { kind: "bool"; value: boolean; span?: Span }
  | { kind: "var"; name: string; typeArgs?: ValueType[]; span?: Span }
  | { kind: "borrow"; mut: boolean; target: LValue; span?: Span }
  | { kind: "unary"; op: UnaryOp; operand: Expr; span?: Span }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr; span?: Span }
  | { kind: "cast"; expr: Expr; targetType: ValueType; span?: Span }
  | { kind: "field"; target: Expr; field: string; span?: Span }
  | { kind: "index"; target: Expr; index: Expr; span?: Span }
  | { kind: "slice_view"; target: Expr; start: Expr; end: Expr; span?: Span }
  | { kind: "call"; func: string; typeArgs?: ValueType[]; args: Expr[]; span?: Span }
  | { kind: "member_call"; target: Expr; member: string; args: Expr[]; span?: Span }
  | { kind: "array_lit"; elements: Expr[]; span?: Span }
  | {
      kind: "alloc";
      arena: string;
      elemType: ValueType;
      count: Expr;
      span?: Span;
    }
  | {
      kind: "struct_init";
      name: string;
      typeArgs?: ValueType[];
      fields: { name: string; value: Expr }[];
      span?: Span;
    }
  | {
      kind: "json_obj";
      fields: { name: string; value: Expr }[];
      span?: Span;
    }
  | {
      kind: "json_encode";
      value: Expr;
      span?: Span;
    }
  | {
      kind: "json_parse";
      targetType: ValueType;
      source: Expr;
      fallible?: boolean;
      resultType?: ValueType;
      span?: Span;
    }
  | {
      kind: "try";
      expr: Expr;
      span?: Span;
    }
  | {
      kind: "coalesce";
      left: Expr;
      right: Expr;
      span?: Span;
    }
  | {
      kind: "embed";
      path: string;
      span?: Span;
    }
  | {
      kind: "tagged_template";
      tag: string;
      parts: string[];
      values: Expr[];
      span?: Span;
    }
  | {
      kind: "array_zero";
      size: ArraySize;
      elemType: ValueType;
      span?: Span;
    }
  | {
      kind: "match_expr";
      subject: Expr;
      arms: MatchExprArm[];
      span?: Span;
    }
  | {
      kind: "list_new";
      arena: string;
      elemType: ValueType;
      cap?: Expr;
      span?: Span;
    }
  | {
      kind: "map_new";
      arena: string;
      keyType: ValueType;
      valType: ValueType;
      cap?: Expr;
      span?: Span;
    };

export interface MatchExprArm {
  kind: "case" | "default";
  variant?: string;
  binding?: string;
  literal?: MatchLiteral;
  guard?: Expr;
  value: Expr;
  span?: Span;
}

// ============================================================================
// Type Utilities
// ============================================================================

export function isIntType(t: TideType | ReturnType): boolean {
  return t.kind === "prim" && INT_TYPES.has(t.name);
}

export function isFloatType(t: TideType | ReturnType): boolean {
  return t.kind === "prim" && FLOAT_TYPES.has(t.name);
}

export function isNumericType(t: TideType | ReturnType): boolean {
  return isIntType(t) || isFloatType(t);
}

export function typesEqual(
  a: TideType | ReturnType,
  b: TideType | ReturnType,
  resolveSize?: (s: ArraySize) => number | undefined
): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "void":
      return true;
    case "prim":
      return a.name === (b as { kind: "prim"; name: PrimitiveType }).name;
    case "named": {
      const bn = b as { kind: "named"; name: string; typeArgs?: ValueType[] };
      if (a.name !== bn.name) return false;
      const aa = a.typeArgs ?? [];
      const ba = bn.typeArgs ?? [];
      if (aa.length !== ba.length) return false;
      for (let i = 0; i < aa.length; i++) {
        if (!typesEqual(aa[i]!, ba[i]!, resolveSize)) return false;
      }
      return true;
    }
    case "handle":
      return a.isolate === (b as { kind: "handle"; isolate: string }).isolate;
    case "array": {
      const ba = b as { kind: "array"; size: ArraySize; elem: ValueType };
      const sa = resolveSize ? resolveSize(a.size) : a.size;
      const sb = resolveSize ? resolveSize(ba.size) : ba.size;
      return sa === sb && typesEqual(a.elem, ba.elem, resolveSize);
    }
    case "slice":
      return typesEqual(a.elem, (b as { kind: "slice"; elem: ValueType }).elem, resolveSize);
    case "list":
      return typesEqual(a.elem, (b as { kind: "list"; elem: ValueType }).elem, resolveSize);
    case "map": {
      const bm = b as { kind: "map"; key: ValueType; value: ValueType };
      return typesEqual(a.key, bm.key, resolveSize) && typesEqual(a.value, bm.value, resolveSize);
    }
    case "arena":
      return true;
    case "fn": {
      const bf = b as { kind: "fn"; params: ValueType[]; returnType: ReturnType };
      if (a.params.length !== bf.params.length) return false;
      for (let i = 0; i < a.params.length; i++) {
        if (!typesEqual(a.params[i]!, bf.params[i]!, resolveSize)) return false;
      }
      return typesEqual(a.returnType, bf.returnType, resolveSize);
    }
  }
}

export function formatType(t: TideType | ReturnType): string {
  switch (t.kind) {
    case "void":
      return "void";
    case "prim":
      return t.name;
    case "named":
      return t.typeArgs && t.typeArgs.length > 0
        ? `${t.name}<${t.typeArgs.map(formatType).join(", ")}>`
        : t.name;
    case "handle":
      return `Handle<${t.isolate}>`;
    case "array":
      return `[${t.size}]${formatType(t.elem)}`;
    case "slice":
      return `${formatType(t.elem)}[]`;
    case "list":
      return `List<${formatType(t.elem)}>`;
    case "map":
      return `Map<${formatType(t.key)}, ${formatType(t.value)}>`;
    case "arena":
      return "Arena";
    case "fn":
      return `fn(${t.params.map(formatType).join(", ")}): ${formatType(t.returnType)}`;
  }
}

export function formatParamType(p: ParamType): string {
  if (p.kind === "value") return formatType(p.type);
  return `${p.mut ? "&mut " : "&"}${formatType(p.type)}`;
}

export function lvalueRootName(lv: LValue): string {
  let cur: LValue = lv;
  while (cur.kind !== "var") {
    cur = cur.target;
  }
  return cur.name;
}
