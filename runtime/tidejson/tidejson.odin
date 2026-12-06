package tidejson

import "core:encoding/json"
import "core:fmt"
import "core:strings"

// ============================================================================
// Tide Dynamic JSON Inspection Helpers (for variable-length arrays & maps)
// ============================================================================

@(private = "file")
_parse_val :: proc(raw: string) -> (json.Value, bool) {
	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 do return nil, false
	v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, context.temp_allocator)
	if err != .None do return nil, false
	return v, true
}

@(private = "file")
_marshal_val :: proc(v: json.Value) -> string {
	data, err := json.marshal(v, {})
	if err != nil do return ""
	return string(data)
}

// Returns true if `raw` is valid JSON.
is_valid :: proc(raw: string) -> bool {
	_, ok := _parse_val(raw)
	return ok
}

// Returns the number of elements in a JSON array, or 0 if not an array.
array_len :: proc(raw: string) -> i32 {
	v, ok := _parse_val(raw)
	if !ok do return 0
	arr, is_arr := v.(json.Array)
	if !is_arr do return 0
	return i32(len(arr))
}

// Returns the i-th element of a JSON array re-serialized as JSON (or "" if OOB).
array_get :: proc(raw: string, idx: i32) -> string {
	v, ok := _parse_val(raw)
	if !ok do return ""
	arr, is_arr := v.(json.Array)
	if !is_arr || idx < 0 || int(idx) >= len(arr) do return ""
	return _marshal_val(arr[idx])
}

// Returns true if JSON object `raw` contains `key`.
has_key :: proc(raw: string, key: string) -> bool {
	v, ok := _parse_val(raw)
	if !ok do return false
	obj, is_obj := v.(json.Object)
	if !is_obj do return false
	_, exists := obj[key]
	return exists
}

// Extracts a string field from JSON object `raw`, or `fallback` if missing/wrong type.
get_str :: proc(raw: string, key: string, fallback: string) -> string {
	v, ok := _parse_val(raw)
	if !ok do return fallback
	obj, is_obj := v.(json.Object)
	if !is_obj do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	if s, sok := val.(json.String); sok {
		return strings.clone(s, context.temp_allocator)
	}
	return fallback
}

// Extracts an integer field from JSON object `raw`, or `fallback` if missing/wrong type.
get_i64 :: proc(raw: string, key: string, fallback: i64) -> i64 {
	v, ok := _parse_val(raw)
	if !ok do return fallback
	obj, is_obj := v.(json.Object)
	if !is_obj do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	#partial switch n in val {
	case json.Integer:
		return i64(n)
	case json.Float:
		return i64(n)
	}
	return fallback
}

// Extracts a boolean field from JSON object `raw`, or `fallback` if missing/wrong type.
get_bool :: proc(raw: string, key: string, fallback: bool) -> bool {
	v, ok := _parse_val(raw)
	if !ok do return fallback
	obj, is_obj := v.(json.Object)
	if !is_obj do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	if b, bok := val.(json.Boolean); bok {
		return b
	}
	return fallback
}

// Extracts a nested field (object, array, or scalar) re-serialized as JSON, or "" if missing.
get_raw :: proc(raw: string, key: string) -> string {
	v, ok := _parse_val(raw)
	if !ok do return ""
	obj, is_obj := v.(json.Object)
	if !is_obj do return ""
	val, exists := obj[key]
	if !exists do return ""
	return _marshal_val(val)
}

// Escapes a Tide string as a JSON string literal (including surrounding quotes).
quote_str :: proc(s: string) -> string {
	data, err := json.marshal(s, {})
	if err != nil do return `""`
	return string(data)
}

// Formats a single-item JSON array `[item_json]` or appends to an existing JSON array string.
array_push_raw :: proc(arr_json: string, item_json: string) -> string {
	trimmed := strings.trim_space(arr_json)
	if len(trimmed) < 2 || trimmed[0] != '[' || trimmed[len(trimmed) - 1] != ']' {
		return fmt.tprintf("[%s]", item_json)
	}
	inner := strings.trim_space(trimmed[1 : len(trimmed) - 1])
	if len(inner) == 0 {
		return fmt.tprintf("[%s]", item_json)
	}
	return fmt.tprintf("[%s,%s]", inner, item_json)
}
