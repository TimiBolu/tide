package tidejson

import "base:runtime"
import "core:encoding/json"
import "core:fmt"
import "core:strings"

// ============================================================================
// Tide Dynamic JSON Inspection Helpers (O(1) cached object & array traversal)
// ============================================================================

// The caches keep their own heap copy of the text they parsed and match on its
// bytes. Matching on the caller's pointer is not safe: scratch is released and
// reused, so a different string can turn up at the same address and length.
@(private = "file", thread_local)
_tl_obj_src: string
@(private = "file", thread_local)
_tl_obj_val: json.Value
@(private = "file", thread_local)
_tl_obj_valid: bool

@(private = "file", thread_local)
_tl_arr_src: string
@(private = "file", thread_local)
_tl_arr_valid: bool
@(private = "file", thread_local)
_tl_arr_items: []string

@(private = "file")
_parse_obj_cached :: proc(raw: string) -> (json.Object, bool) {
	if len(raw) == 0 do return nil, false
	if _tl_obj_valid && _tl_obj_src == raw {
		obj, ok := _tl_obj_val.(json.Object)
		return obj, ok
	}
	heap := runtime.default_allocator()
	if _tl_obj_valid {
		json.destroy_value(_tl_obj_val, heap)
		delete(_tl_obj_src, heap)
		_tl_obj_src = ""
		_tl_obj_valid = false
	}
	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 do return nil, false
	v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, heap)
	if err != .None do return nil, false
	_tl_obj_src = strings.clone(raw, heap)
	_tl_obj_val = v
	_tl_obj_valid = true
	obj, ok := v.(json.Object)
	return obj, ok
}

@(private = "file")
_ensure_arr_cached :: proc(raw: string) -> []string {
	if len(raw) == 0 do return nil
	if _tl_arr_valid && _tl_arr_src == raw {
		return _tl_arr_items
	}
	heap := runtime.default_allocator()
	if _tl_arr_valid {
		for s in _tl_arr_items {
			delete(s, heap)
		}
		delete(_tl_arr_items, heap)
		_tl_arr_items = nil
		delete(_tl_arr_src, heap)
		_tl_arr_src = ""
		_tl_arr_valid = false
	}

	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 || trimmed[0] != '[' do return nil
	v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, heap)
	if err != .None do return nil
	defer json.destroy_value(v, heap)
	arr, is_arr := v.(json.Array)
	if !is_arr do return nil

	items := make([]string, len(arr), heap)
	for i in 0 ..< len(arr) {
		data, merr := json.marshal(arr[i], {}, heap)
		if merr == nil {
			items[i] = string(data)
		}
	}
	_tl_arr_src = strings.clone(raw, heap)
	_tl_arr_valid = true
	_tl_arr_items = items
	return _tl_arr_items
}

// Returns true if `raw` is valid JSON.
is_valid :: proc(raw: string) -> bool {
	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 do return false
	if trimmed[0] == '{' {
		_, ok := _parse_obj_cached(raw)
		return ok
	}
	if trimmed[0] == '[' {
		items := _ensure_arr_cached(raw)
		return items != nil || trimmed == "[]"
	}
	heap := runtime.default_allocator()
	v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, heap)
	if err != .None do return false
	json.destroy_value(v, heap)
	return true
}

// Returns the number of elements in a JSON array, or 0 if not an array.
array_len :: proc(raw: string) -> i32 {
	items := _ensure_arr_cached(raw)
	return i32(len(items))
}

// Returns the i-th element of a JSON array re-serialized as JSON (or "" if OOB).
array_get :: proc(raw: string, idx: i32) -> string {
	items := _ensure_arr_cached(raw)
	if idx < 0 || int(idx) >= len(items) do return ""
	// The cached items are freed when another array is parsed. Return a copy in scratch.
	return strings.clone(items[int(idx)], context.temp_allocator)
}

// Returns true if JSON object `raw` contains `key`.
has_key :: proc(raw: string, key: string) -> bool {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return false
	_, exists := obj[key]
	return exists
}

// Extracts a string field from JSON object `raw`, or `fallback` if missing/wrong type.
get_str :: proc(raw: string, key: string, fallback: string) -> string {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	if s, sok := val.(json.String); sok {
		return strings.clone(s, context.temp_allocator)
	}
	return fallback
}

// Extracts an integer field from JSON object `raw`, or `fallback` if missing/wrong type.
get_i64 :: proc(raw: string, key: string, fallback: i64) -> i64 {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	if iv, iok := val.(json.Integer); iok {
		return i64(iv)
	}
	if fv, fok := val.(json.Float); fok {
		return i64(fv)
	}
	return fallback
}

// Extracts a boolean field from JSON object `raw`, or `fallback` if missing/wrong type.
get_bool :: proc(raw: string, key: string, fallback: bool) -> bool {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	if bv, bok := val.(json.Boolean); bok {
		return bool(bv)
	}
	return fallback
}

// Extracts any nested JSON value (object, array, string, number) as raw JSON text.
get_raw :: proc(raw: string, key: string) -> string {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return ""
	val, exists := obj[key]
	if !exists do return ""
	data, err := json.marshal(val, {}, context.temp_allocator)
	if err != nil do return ""
	return string(data)
}

// Properly JSON-escapes a string and wraps it in double quotes.
quote_str :: proc(s: string) -> string {
	data, err := json.marshal(s, {}, context.temp_allocator)
	if err != nil do return `""`
	return string(data)
}

// Appends a raw JSON element to a JSON array string.
array_push_raw :: proc(arr_json: string, item_json: string) -> string {
	trimmed := strings.trim_space(arr_json)
	if len(trimmed) < 2 || trimmed[0] != '[' || trimmed[len(trimmed) - 1] != ']' {
		return fmt.tprintf("[%s]", item_json)
	}
	inner := strings.trim_space(trimmed[1:len(trimmed) - 1])
	if len(inner) == 0 {
		return fmt.tprintf("[%s]", item_json)
	}
	return fmt.tprintf("[%s,%s]", inner, item_json)
}

// Coerces a raw JSON value (e.g. from `doc.field`) to an unquoted string, or `fallback`.
as_str :: proc(raw: string, fallback: string) -> string {
	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 || trimmed == "null" do return fallback
	if trimmed[0] == '"' {
		v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, context.temp_allocator)
		if err == .None {
			if s, ok := v.(json.String); ok {
				return s
			}
		}
		return fallback
	}
	return trimmed
}

// Coerces a raw JSON value to i64, or `fallback`.
as_i64 :: proc(raw: string, fallback: i64) -> i64 {
	trimmed := strings.trim_space(raw)
	if len(trimmed) == 0 || trimmed == "null" do return fallback
	v, err := json.parse(transmute([]u8)trimmed, json.DEFAULT_SPECIFICATION, true, context.temp_allocator)
	if err != .None do return fallback
	if iv, ok := v.(json.Integer); ok do return i64(iv)
	if fv, ok := v.(json.Float); ok do return i64(fv)
	return fallback
}

// Coerces a raw JSON value to bool, or `fallback`.
as_bool :: proc(raw: string, fallback: bool) -> bool {
	trimmed := strings.trim_space(raw)
	if trimmed == "true" do return true
	if trimmed == "false" do return false
	return fallback
}

// Returns the number of keys in a JSON object, or 0 if not an object.
obj_len :: proc(raw: string) -> i32 {
	obj, ok := _parse_obj_cached(raw)
	if !ok do return 0
	return i32(len(obj))
}

// Removes all insignificant whitespace/newlines outside JSON strings (ideal for NDJSON/stdio JSON-RPC).
compact :: proc(raw: string) -> string {
	b: strings.Builder
	strings.builder_init(&b, context.temp_allocator)
	in_str := false
	esc := false
	for i := 0; i < len(raw); i += 1 {
		c := raw[i]
		if in_str {
			strings.write_byte(&b, c)
			if esc {
				esc = false
			} else if c == '\\' {
				esc = true
			} else if c == '"' {
				in_str = false
			}
		} else {
			if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
				continue
			}
			strings.write_byte(&b, c)
			if c == '"' {
				in_str = true
			}
		}
	}
	return strings.to_string(b)
}

// ============================================================================
// Single-Pass Chained Path Traversal (walks cached json.Object without re-marshaling)
// ============================================================================

@(private = "file")
_walk_path :: proc(raw: string, keys: []string) -> (json.Value, bool) {
	if len(keys) == 0 do return nil, false
	obj, ok := _parse_obj_cached(raw)
	if !ok do return nil, false
	cur: json.Value = obj
	for k in keys {
		cur_obj, is_obj := cur.(json.Object)
		if !is_obj do return nil, false
		next, exists := cur_obj[k]
		if !exists do return nil, false
		cur = next
	}
	return cur, true
}

has_path :: proc(raw: string, keys: []string) -> bool {
	_, ok := _walk_path(raw, keys)
	return ok
}

get_path_raw :: proc(raw: string, keys: []string) -> string {
	val, ok := _walk_path(raw, keys)
	if !ok do return ""
	data, err := json.marshal(val, {}, context.temp_allocator)
	if err != nil do return ""
	return string(data)
}

get_path_str :: proc(raw: string, keys: []string, fallback: string) -> string {
	val, ok := _walk_path(raw, keys)
	if !ok do return fallback
	if s, sok := val.(json.String); sok {
		return strings.clone(s, context.temp_allocator)
	}
	return fallback
}

get_path_i64 :: proc(raw: string, keys: []string, fallback: i64) -> i64 {
	val, ok := _walk_path(raw, keys)
	if !ok do return fallback
	if iv, iok := val.(json.Integer); iok {
		return i64(iv)
	}
	if fv, fok := val.(json.Float); fok {
		return i64(fv)
	}
	return fallback
}

get_path_bool :: proc(raw: string, keys: []string, fallback: bool) -> bool {
	val, ok := _walk_path(raw, keys)
	if !ok do return fallback
	if b, bok := val.(json.Boolean); bok {
		return bool(b)
	}
	return fallback
}
