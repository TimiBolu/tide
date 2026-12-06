; Tide v2.0 syntax highlighting for Zed (using bundled TypeScript Tree-sitter grammar)
; Note: more specific rules come AFTER generic fallbacks so they take precedence.

; Strings & Template Strings first so child captures (${...}, \n escapes) take precedence
(string) @string
(string_fragment) @string
(template_string) @string
(escape_sequence) @string.escape
(template_substitution
  "${" @punctuation.special
  "}" @punctuation.special)

; Generic variable fallback
(identifier) @variable

; Properties & Parameters
(property_identifier) @property
(shorthand_property_identifier) @property
(shorthand_property_identifier_pattern) @property
(required_parameter
  pattern: (identifier) @variable.parameter)

; User-defined types (PascalCase) & Constants (UPPER_SNAKE_CASE)
(type_identifier) @type
((identifier) @type
  (#match? @type "^[A-Z][a-zA-Z0-9_]*$"))
((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]+$"))

; Functions & Methods
(function_declaration
  name: (identifier) @function)

(call_expression
  function: (identifier) @function)

(call_expression
  function: (member_expression
    property: (property_identifier) @function.method))

; Primitive & built-in types
(predefined_type) @type.builtin
((identifier) @type.builtin
  (#match? @type.builtin "^(int|i8|i16|i32|i64|u8|u16|u32|u64|f32|f64|bool|char|string|void|Json|Arena|Handle)$"))
((type_identifier) @type.builtin
  (#match? @type.builtin "^(int|i8|i16|i32|i64|u8|u16|u32|u64|f32|f64|bool|char|string|void|Json|Arena|Handle)$"))

; Built-in functions
((identifier) @function.builtin
  (#match? @function.builtin "^(alloc|json|json_from|json_parse|print|println|assert|spawn|send|after|self_handle|stop_isolates|run_isolates)$"))

; Decorators / compile-time directives (@embed)
(decorator) @attribute
"@" @attribute

; Keywords
[
  "import"
  "const"
  "type"
  "enum"
  "function"
  "let"
  "var"
  "if"
  "else"
  "while"
  "for"
  "of"
  "case"
  "default"
  "break"
  "continue"
  "return"
  "as"
] @keyword

((identifier) @keyword
  (#match? @keyword "^(pub|struct|union|impl|use|extern|fn|mut|match|arena|defer|isolate|parallel|task|test)$"))

((identifier) @variable.special
  (#match? @variable.special "^(self|sender)$"))

; Literals & Comments
(comment) @comment
(number) @number
[
  (true)
  (false)
] @boolean

; Operators & Punctuation
[
  "+"
  "-"
  "*"
  "/"
  "%"
  "="
  "+="
  "-="
  "*="
  "/="
  "%="
  "&="
  "|="
  "^="
  "<<="
  ">>="
  "=="
  "!="
  "<"
  "<="
  ">"
  ">="
  "&&"
  "||"
  "!"
  "&"
  "|"
  "^"
  "~"
  "<<"
  ">>"
  "?"
  "??"
] @operator

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
] @punctuation.bracket

[
  ","
  ";"
  ":"
  "."
] @punctuation.delimiter
