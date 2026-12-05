package tina

// Compatibility helper for Odin dev-2024-09 #soa field indexing LLVM codegen.
@(private = "package")
_soa_ptr :: #force_inline proc "contextless" (p: [^]$T) -> [^]T {
	return p
}
