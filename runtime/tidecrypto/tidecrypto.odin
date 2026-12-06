package tidecrypto

import "core:crypto"
import "core:crypto/hash"
import "core:crypto/hmac"
import "core:encoding/hex"

// Generate `n_bytes` of cryptographically secure random bytes as lowercase hex.
rand_hex :: proc(n_bytes: i32) -> string {
	n := int(n_bytes)
	if n <= 0 do return ""
	if n > 256 do n = 256
	buf: [256]u8
	crypto.rand_bytes(buf[:n])
	encoded := hex.encode(buf[:n])
	return string(encoded)
}

// Compute SHA-256 digest of `data` as a 64-character lowercase hex string.
sha256_hex :: proc(data: string) -> string {
	digest := hash.hash_string(.SHA256, data)
	defer delete(digest)
	encoded := hex.encode(digest)
	return string(encoded)
}

// Compute HMAC-SHA256(key, msg) as a 64-character lowercase hex string.
hmac_sha256_hex :: proc(key: string, msg: string) -> string {
	buf: [32]u8
	hmac.sum(.SHA256, buf[:], transmute([]u8)msg, transmute([]u8)key)
	encoded := hex.encode(buf[:])
	return string(encoded)
}

// Constant-time string equality check (resistant to timing side-channels).
const_eq :: proc(a: string, b: string) -> bool {
	if len(a) != len(b) do return false
	return crypto.compare_constant_time(transmute([]u8)a, transmute([]u8)b) == 1
}
