package tideio

import "core:os"
import "core:strings"

read_file :: proc(path: string) -> string {
	data, ok := os.read_entire_file(path, context.temp_allocator)
	if !ok do return ""
	return string(data)
}

write_file :: proc(path: string, content: string) -> bool {
	return os.write_entire_file(path, transmute([]u8)content)
}

file_exists :: proc(path: string) -> bool {
	return os.exists(path)
}

delete_file :: proc(path: string) -> bool {
	return os.remove(path) == os.ERROR_NONE
}

get_env :: proc(key: string, fallback: string) -> string {
	val, found := os.lookup_env(key)
	if !found || len(val) == 0 do return fallback
	return val
}

append_line :: proc(base: string, line: string) -> string {
	return strings.concatenate({base, line, "\n"}, context.temp_allocator)
}
