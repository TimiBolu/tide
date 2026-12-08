package tidecrypto

import "base:runtime"
import "core:crypto"
import "core:crypto/chacha20poly1305"
import "core:crypto/hash"
import "core:crypto/hkdf"
import "core:crypto/hmac"
import "core:crypto/x25519"
import "core:encoding/base64"
import "core:encoding/endian"
import "core:encoding/hex"
import "core:mem"

@(private = "file", thread_local)
_tl_last_ok: bool

@(private = "file", thread_local)
_tl_buf: [dynamic]u8

last_ok :: proc() -> bool {
	return _tl_last_ok
}

// Generate `n_bytes` of cryptographically secure random bytes as lowercase hex.
rand_hex :: proc(n_bytes: i32) -> string {
	n := int(n_bytes)
	if n <= 0 do return ""
	if n > 256 do n = 256
	buf: [256]u8
	crypto.rand_bytes(buf[:n])
	encoded := hex.encode(buf[:n], context.temp_allocator)
	return string(encoded)
}

// Compute SHA-256 digest of `data` as a 64-character lowercase hex string.
sha256_hex :: proc(data: string) -> string {
	digest := hash.hash_string(.SHA256, data, context.temp_allocator)
	encoded := hex.encode(digest, context.temp_allocator)
	return string(encoded)
}

// Compute HMAC-SHA256(key, msg) as a 64-character lowercase hex string.
hmac_sha256_hex :: proc(key: string, msg: string) -> string {
	buf: [32]u8
	hmac.sum(.SHA256, buf[:], transmute([]u8)msg, transmute([]u8)key)
	encoded := hex.encode(buf[:], context.temp_allocator)
	return string(encoded)
}

// Constant-time string equality check (resistant to timing side-channels).
const_eq :: proc(a: string, b: string) -> bool {
	if len(a) != len(b) do return false
	return crypto.compare_constant_time(transmute([]u8)a, transmute([]u8)b) == 1
}

// Standard Base64 encode/decode.
b64_encode :: proc(data: string) -> string {
	return base64.encode(transmute([]u8)data, base64.ENC_TABLE, context.temp_allocator)
}

b64_decode :: proc(b64: string) -> string {
	out, err := base64.decode(b64, base64.DEC_TABLE, context.temp_allocator)
	if err != .None {
		_tl_last_ok = false
		return ""
	}
	_tl_last_ok = true
	return string(out)
}

// Thread-local binary buffer builder (returns standard Base64).
buf_reset :: proc() {
	if _tl_buf == nil {
		_tl_buf = make([dynamic]u8, 0, 256, runtime.default_allocator())
	} else {
		clear(&_tl_buf)
	}
}

buf_push_u32_be :: proc(v: i32) {
	if _tl_buf == nil {
		_tl_buf = make([dynamic]u8, 0, 256, runtime.default_allocator())
	}
	b: [4]u8
	endian.put_u32(b[:], .Big, u32(v))
	append(&_tl_buf, ..b[:])
}

buf_push_u64_be :: proc(v: i64) {
	if _tl_buf == nil {
		_tl_buf = make([dynamic]u8, 0, 256, runtime.default_allocator())
	}
	b: [8]u8
	endian.put_u64(b[:], .Big, u64(v))
	append(&_tl_buf, ..b[:])
}

buf_push_str :: proc(s: string) {
	if _tl_buf == nil {
		_tl_buf = make([dynamic]u8, 0, 256, runtime.default_allocator())
	}
	append(&_tl_buf, ..transmute([]u8)s)
}

buf_push_b64 :: proc(b64: string) -> bool {
	raw, err := base64.decode(b64, base64.DEC_TABLE, context.temp_allocator)
	if err != .None do return false
	if _tl_buf == nil {
		_tl_buf = make([dynamic]u8, 0, 256, runtime.default_allocator())
	}
	append(&_tl_buf, ..raw)
	return true
}

buf_finish_b64 :: proc() -> string {
	if _tl_buf == nil do return ""
	res := base64.encode(_tl_buf[:], base64.ENC_TABLE, context.temp_allocator)
	clear(&_tl_buf)
	return res
}

// X25519 key generation (32 random bytes, returned as standard Base64).
x25519_keygen :: proc() -> string {
	sec: [x25519.SCALAR_SIZE]u8
	defer mem.zero_explicit(&sec, size_of(sec))
	crypto.rand_bytes(sec[:])
	_tl_last_ok = true
	return base64.encode(sec[:], base64.ENC_TABLE, context.temp_allocator)
}

// X25519 public key derivation from a Base64-encoded 32-byte secret key.
x25519_public :: proc(secret_b64: string) -> string {
	sec, err := base64.decode(secret_b64, base64.DEC_TABLE, context.temp_allocator)
	if err != .None || len(sec) != x25519.SCALAR_SIZE {
		_tl_last_ok = false
		return ""
	}
	defer mem.zero_explicit(raw_data(sec), len(sec))
	pub: [x25519.POINT_SIZE]u8
	x25519.scalarmult_basepoint(pub[:], sec)
	_tl_last_ok = true
	return base64.encode(pub[:], base64.ENC_TABLE, context.temp_allocator)
}

// X25519 Diffie-Hellman shared secret (rejects all-zero non-contributory points).
x25519_shared :: proc(secret_b64: string, peer_pub_b64: string) -> string {
	sec, err1 := base64.decode(secret_b64, base64.DEC_TABLE, context.temp_allocator)
	if err1 != .None || len(sec) != x25519.SCALAR_SIZE {
		_tl_last_ok = false
		return ""
	}
	defer mem.zero_explicit(raw_data(sec), len(sec))
	pub, err2 := base64.decode(peer_pub_b64, base64.DEC_TABLE, context.temp_allocator)
	if err2 != .None || len(pub) != x25519.POINT_SIZE {
		_tl_last_ok = false
		return ""
	}
	shared: [x25519.POINT_SIZE]u8
	defer mem.zero_explicit(&shared, size_of(shared))
	x25519.scalarmult(shared[:], sec, pub)
	// Reject low-order non-contributory points (RFC 7748 Section 6.1).
	acc: u8 = 0
	for b in shared {
		acc |= b
	}
	if acc == 0 {
		_tl_last_ok = false
		return ""
	}
	_tl_last_ok = true
	return base64.encode(shared[:], base64.ENC_TABLE, context.temp_allocator)
}

// HKDF-SHA256 Extract-and-Expand (all inputs/outputs Base64-encoded).
hkdf_sha256 :: proc(ikm_b64: string, salt_b64: string, info_b64: string, out_len: i32) -> string {
	n := int(out_len)
	if n <= 0 || n > 256 {
		_tl_last_ok = false
		return ""
	}
	ikm, err1 := base64.decode(ikm_b64, base64.DEC_TABLE, context.temp_allocator)
	salt, err2 := base64.decode(salt_b64, base64.DEC_TABLE, context.temp_allocator)
	info, err3 := base64.decode(info_b64, base64.DEC_TABLE, context.temp_allocator)
	if err1 != .None || err2 != .None || err3 != .None {
		_tl_last_ok = false
		return ""
	}
	defer mem.zero_explicit(raw_data(ikm), len(ikm))
	okm: [256]u8
	defer mem.zero_explicit(&okm, size_of(okm))
	hkdf.extract_and_expand(.SHA256, salt, ikm, info, okm[:n])
	_tl_last_ok = true
	return base64.encode(okm[:n], base64.ENC_TABLE, context.temp_allocator)
}

// XChaCha20-Poly1305 seal: returns Base64(ciphertext || 16-byte tag).
xchacha20poly1305_seal :: proc(key_b64: string, nonce_b64: string, plaintext: string, aad_b64: string) -> string {
	key, err1 := base64.decode(key_b64, base64.DEC_TABLE, context.temp_allocator)
	nonce, err2 := base64.decode(nonce_b64, base64.DEC_TABLE, context.temp_allocator)
	aad, err3 := base64.decode(aad_b64, base64.DEC_TABLE, context.temp_allocator)
	if err1 != .None || err2 != .None || err3 != .None || len(key) != chacha20poly1305.KEY_SIZE || len(nonce) != chacha20poly1305.XIV_SIZE {
		_tl_last_ok = false
		return ""
	}
	defer mem.zero_explicit(raw_data(key), len(key))
	ctx: chacha20poly1305.Context
	chacha20poly1305.init_xchacha(&ctx, key)
	defer chacha20poly1305.reset(&ctx)

	pt := transmute([]u8)plaintext
	out := make([]u8, len(pt) + chacha20poly1305.TAG_SIZE, context.temp_allocator)
	chacha20poly1305.seal(&ctx, out[:len(pt)], out[len(pt):], nonce, aad, pt)
	_tl_last_ok = true
	return base64.encode(out, base64.ENC_TABLE, context.temp_allocator)
}

// XChaCha20-Poly1305 open: decrypts Base64(ciphertext || 16-byte tag), sets last_ok().
xchacha20poly1305_open :: proc(key_b64: string, nonce_b64: string, ct_b64: string, aad_b64: string) -> string {
	key, err1 := base64.decode(key_b64, base64.DEC_TABLE, context.temp_allocator)
	nonce, err2 := base64.decode(nonce_b64, base64.DEC_TABLE, context.temp_allocator)
	ct_tag, err3 := base64.decode(ct_b64, base64.DEC_TABLE, context.temp_allocator)
	aad, err4 := base64.decode(aad_b64, base64.DEC_TABLE, context.temp_allocator)
	if err1 != .None || err2 != .None || err3 != .None || err4 != .None ||
	   len(key) != chacha20poly1305.KEY_SIZE || len(nonce) != chacha20poly1305.XIV_SIZE ||
	   len(ct_tag) < chacha20poly1305.TAG_SIZE {
		_tl_last_ok = false
		return ""
	}
	defer mem.zero_explicit(raw_data(key), len(key))
	ctx: chacha20poly1305.Context
	chacha20poly1305.init_xchacha(&ctx, key)
	defer chacha20poly1305.reset(&ctx)

	ct_len := len(ct_tag) - chacha20poly1305.TAG_SIZE
	ct := ct_tag[:ct_len]
	tag := ct_tag[ct_len:]
	dst := make([]u8, ct_len, context.temp_allocator)
	if !chacha20poly1305.open(&ctx, dst, nonce, aad, ct, tag) {
		mem.zero_explicit(raw_data(dst), len(dst))
		_tl_last_ok = false
		return ""
	}
	_tl_last_ok = true
	return string(dst)
}
