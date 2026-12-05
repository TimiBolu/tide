# Zed Editor Support for Tide

Tide ships with a full JSON-RPC 2.0 Language Server (`tide-lsp`) providing:
- Live compile-time safety diagnostics (`INV-1`–`INV-5`, `TYPE`, `SCOPE`, `PARSE`, `LEX`)
- Hover signatures for functions, structs, enums, unions, consts, and type aliases
- Go-to-definition (`Cmd+Click` / `gd`), including across `import`ed `.tide` files
- Document symbols outline (`Cmd+Shift+O`)
- Autocomplete for symbols, keywords, primitives, and built-ins

## Setup in Zed (2 Steps)

1. **Install Dev Extension**:
   In Zed, open the Command Palette (`Cmd+Shift+P`) → run **`zed: install dev extension`** → select `editors/zed/`.
2. **Point Zed to `tide-lsp`** in `~/.config/zed/settings.json`:
   ```json
   {
     "lsp": {
       "tide-lsp": {
         "binary": {
           "path": "/Users/timiadesina/.local/bin/tide-lsp"
         }
       }
     }
   }
   ```

> **Quick fallback without Dev Extension**: You can also map `*.tide` to TypeScript highlighting in `~/.config/zed/settings.json` (`"file_types": { "TypeScript": ["tide"] }`) and attach `tide-lsp` directly.
