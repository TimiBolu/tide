package tina_sanitizer

// Compatibility shim for Odin versions prior to `base:sanitizer` (dev-2026-05).

address_poison_rawptr :: #force_inline proc "contextless" (ptr: rawptr, size: int) {}
address_unpoison_rawptr :: #force_inline proc "contextless" (ptr: rawptr, size: int) {}
address_region_is_poisoned_rawptr :: #force_inline proc "contextless" (ptr: rawptr, size: int) -> rawptr {
	return nil
}
