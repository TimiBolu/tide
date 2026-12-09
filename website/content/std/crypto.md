# std/crypto

`std/crypto` holds the building blocks for tokens, signatures and encrypted messages: secure random bytes, SHA-256, HMAC, Base64, X25519 key agreement, HKDF and XChaCha20-Poly1305. They come from Odin's `core:crypto`. It needs no capability.

```tide fragment
import "std/crypto";
```

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

## How it fits together

**Bytes travel as text.** A Tide `string` can hold any bytes, but keys, nonces and ciphertexts are awkward to print, store and send that way. So the module has two conventions:

- Digests and random tokens are **lower-case hexadecimal**: `crypto_rand_hex`, `crypto_sha256_hex`, `crypto_hmac_sha256_hex`.
- Keys, nonces, salts, shared secrets and ciphertexts are **standard Base64** with `=` padding. Every parameter whose name ends in `_b64` expects it, and the key and cipher functions return it.

The message to encrypt, the data to hash and the HMAC key are plain strings, used byte for byte.

**Failure is a flag.** The functions return strings, and a string cannot say "this failed". A function that can fail returns `""` and records the failure. `crypto_last_ok()` reads the record. Call it straight after the function, before any other call into this module. `""` alone is not enough to go by: decrypting an empty message also gives `""`, with the flag `true`.

**The order of calls for an encrypted exchange between two parties:**

1. Each side makes a secret key with `crypto_x25519_keygen` and derives its public key with `crypto_x25519_public`. The public keys are exchanged in the open.
2. Each side calls `crypto_x25519_shared` with its own secret and the other's public key. Both get the same shared secret.
3. The shared secret goes through `crypto_hkdf_sha256` to become a 32-byte cipher key. Do not use the shared secret as a key directly.
4. `crypto_xchacha20poly1305_seal` encrypts with the key and a nonce. `crypto_xchacha20poly1305_open` decrypts with the same key and nonce and refuses a message that was changed.

**The nonce.** Sealing takes a 24-byte nonce. It need not be secret and is sent along with the ciphertext, but it must never be used twice with one key. Make a fresh random one for every message. The examples show how.

**The byte builder.** Some inputs are binary: a length before a field, a counter, two keys joined. `crypto_buf_reset`, the `crypto_buf_push_` functions and `crypto_buf_finish_b64` put such bytes together and hand them back as Base64, ready for a `_b64` parameter.

**Memory and threads.** Every string returned is a copy that the caller may keep. The flag and the byte builder are kept per thread, so threads do not disturb each other, and nothing has to be freed or closed. Secret keys are plain strings in the program's memory. The module wipes its own working copies, not the caller's.

## Functions

### The failure flag

`crypto_last_ok(): bool`

Whether the last call on this thread that sets the flag succeeded. The calls that set it are `crypto_b64_decode`, `crypto_x25519_keygen`, `crypto_x25519_public`, `crypto_x25519_shared`, `crypto_hkdf_sha256`, `crypto_xchacha20poly1305_seal` and `crypto_xchacha20poly1305_open`. The other functions leave it alone. Before the first such call it is `false`.

### Random values

`crypto_rand_hex(n_bytes: i32): string`

`n_bytes` bytes from the system's secure random source, written as lower-case hexadecimal. The string is twice as long as `n_bytes`. 16 bytes are enough for a session token or a request id.

It returns `""` when `n_bytes` is zero or less. At most 256 bytes are produced: a larger request returns 512 characters and does not say that it was cut.

### Hashing

`crypto_sha256_hex(data: string): string`

The SHA-256 digest of the bytes of `data`, as 64 lower-case hexadecimal characters. It cannot fail. The digest of `""` is `e3b0c442...`.

SHA-256 alone is not a way to store passwords. It is fast, which is what an attacker guessing passwords wants.

`crypto_hmac_sha256_hex(key: string, msg: string): string`

The HMAC-SHA256 of `msg` under `key`, as 64 lower-case hexadecimal characters. Both are used as raw bytes. It cannot fail. Someone who does not have `key` cannot produce the value, which is what makes it a signature for webhooks, cookies and tokens.

`crypto_const_eq(a: string, b: string): bool`

`true` when the two strings are equal. For strings of the same length, the time it takes does not depend on where they first differ, so an attacker cannot learn a secret one byte at a time by timing the answer. Strings of different lengths return `false` at once.

Compare signatures and tokens with this, not with `==`.

### Base64

`crypto_b64_encode(data: string): string`

The bytes of `data` in standard Base64, with the alphabet `A-Z a-z 0-9 + /` and `=` padding. It cannot fail. `""` gives `""`.

`crypto_b64_decode(b64: string): string`

The bytes that `b64` stands for, as a string. Text without its `=` padding decodes the same as text with it.

The input is not checked. Characters outside the Base64 alphabet do not cause a failure. They decode to meaningless bytes, and `crypto_last_ok()` is `true` afterwards all the same. The one-character text `=` stops the program. Do not rely on this function to tell good input from bad: check the length and the characters of untrusted text first.

The URL-safe alphabet with `-` and `_` is not understood.

### Byte builder

One buffer per thread.

`crypto_buf_reset(): void`

Empties the buffer. Call it before building a new value.

`crypto_buf_push_u32_be(v: i32): void`

Adds the four bytes of `v`, highest byte first.

`crypto_buf_push_u64_be(v: i64): void`

Adds the eight bytes of `v`, highest byte first.

`crypto_buf_push_str(s: string): void`

Adds the bytes of `s`.

`crypto_buf_push_b64(b64: string): bool`

Decodes `b64` and adds the bytes it stands for. This is how a key or a nonce is put into the buffer. It returns `true`. Like `crypto_b64_decode`, it does not detect text that is not Base64.

`crypto_buf_finish_b64(): string`

Everything in the buffer as Base64, after which the buffer is empty. It returns `""` when the buffer is empty.

There is one buffer per thread, not one per caller. Finish one value before a function that builds another is called.

### X25519 key agreement

`crypto_x25519_keygen(): string`

A new secret key: 32 random bytes as Base64, 44 characters. It cannot fail and sets the flag `true`. Keep the result secret.

The result is also a sound source of 32 random bytes for other uses, such as a cipher key that is not derived from an exchange.

`crypto_x25519_public(secret_b64: string): string`

The public key that belongs to a secret key, as Base64. The same secret always gives the same public key. It returns `""` with the flag `false` when `secret_b64` does not decode to exactly 32 bytes.

`crypto_x25519_shared(secret_b64: string, peer_pub_b64: string): string`

The shared secret of this side's secret key and the other side's public key: 32 bytes as Base64. The two sides compute the same value, each from its own secret and the other's public key.

It returns `""` with the flag `false` when either input does not decode to exactly 32 bytes, and when the result would be all zero bytes, which happens with a public key crafted to force a known secret. Always test the flag here.

### Key derivation

`crypto_hkdf_sha256(ikm_b64: string, salt_b64: string, info_b64: string, out_len: i32): string`

Derives `out_len` bytes of key from the input key material `ikm_b64` with HKDF-SHA256, and returns them as Base64.

- `ikm_b64` is the secret to start from, such as an X25519 shared secret.
- `salt_b64` is an optional value that need not be secret. `""` means none.
- `info_b64` names the purpose of the key. Different `info` values give unrelated keys from one secret, so one exchange can supply a key for each direction. `""` means none. It is Base64 like the rest: pass `crypto_b64_encode("my-app v1 upload")`.
- `out_len` is from 1 to 256. A cipher key is 32.

The same inputs always give the same output. It returns `""` with the flag `false` when `out_len` is outside 1 to 256.

### Authenticated encryption

`crypto_xchacha20poly1305_seal(key_b64: string, nonce_b64: string, plaintext: string, aad_b64: string): string`

Encrypts `plaintext` and returns the ciphertext followed by a 16-byte authentication tag, together as Base64.

- `key_b64` must decode to 32 bytes.
- `nonce_b64` must decode to 24 bytes, and must be new for every message under this key.
- `plaintext` is a plain string, not Base64. It may be empty.
- `aad_b64` is additional data that is not encrypted but is bound to the message: opening fails unless the same value is given. Use it for a header or a record id that travels in the clear. `""` means none.

It returns `""` with the flag `false` when the key or the nonce has the wrong length. The receiver needs the nonce, so send it beside the ciphertext.

`crypto_xchacha20poly1305_open(key_b64: string, nonce_b64: string, ct_b64: string, aad_b64: string): string`

Checks and decrypts what `crypto_xchacha20poly1305_seal` produced, and returns the plaintext.

It returns `""` with the flag `false` when the key or the nonce has the wrong length, when `ct_b64` is shorter than a tag, and when the check fails. The check fails when the key, the nonce or the additional data differs from what was used to seal, and when one bit of the ciphertext has been changed. Nothing of a message that fails the check is returned.

Test `crypto_last_ok()` after every call. An empty plaintext also comes back as `""`.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/crypto";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/crypto" as crypto;`, `crypto.crypto_sha256_hex(s)` and `crypto.sha256_hex(s)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `crypto_rand_hex` | `rand_hex` |
| `crypto_sha256_hex` | `sha256_hex` |
| `crypto_hmac_sha256_hex` | `hmac_sha256_hex` |
| `crypto_const_eq` | `const_eq` |
| `crypto_last_ok` | `last_ok` |
| `crypto_b64_encode` | `b64_encode` |
| `crypto_b64_decode` | `b64_decode` |
| `crypto_buf_reset` | `buf_reset` |
| `crypto_buf_push_u32_be` | `buf_push_u32_be` |
| `crypto_buf_push_u64_be` | `buf_push_u64_be` |
| `crypto_buf_push_str` | `buf_push_str` |
| `crypto_buf_push_b64` | `buf_push_b64` |
| `crypto_buf_finish_b64` | `buf_finish_b64` |
| `crypto_x25519_keygen` | `x25519_keygen` |
| `crypto_x25519_public` | `x25519_public` |
| `crypto_x25519_shared` | `x25519_shared` |
| `crypto_hkdf_sha256` | `hkdf_sha256` |
| `crypto_xchacha20poly1305_seal` | `xchacha20poly1305_seal` |
| `crypto_xchacha20poly1305_open` | `xchacha20poly1305_open` |

## Examples

Hashing, and a random token. The token differs on every run, so only its length is printed.

```tide check
import "std/crypto";

fn main(): void {
    println(crypto_sha256_hex("abc"));
    println(crypto_b64_encode("hello"), crypto_b64_decode("aGVsbG8="));

    let token = crypto_rand_hex(16);
    println(token.len);
}
```

A native build prints:

```
ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
aGVsbG8= hello
32
```

Signing a message and checking the signature in constant time.

```tide check
import "std/crypto";

fn sign(secret: string, body: string): string {
    return crypto_hmac_sha256_hex(secret, body);
}

fn verify(secret: string, body: string, signature: string): bool {
    return crypto_const_eq(sign(secret, body), signature);
}

fn main(): void {
    let secret = "key";
    let body = "The quick brown fox jumps over the lazy dog";

    let signature = sign(secret, body);
    println(signature);
    println(verify(secret, body, signature));
    println(verify(secret, body + "!", signature));
    println(verify("another key", body, signature));
}
```

A native build prints:

```
f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8
true
false
false
```

Two parties agree on a key. Each uses only its own secret and the other's public key, and both arrive at the same cipher key.

```tide check
import "std/crypto";

fn session_key(my_secret: string, their_public: string): string {
    let shared = crypto_x25519_shared(my_secret, their_public);
    if !crypto_last_ok() {
        return "";
    }
    return crypto_hkdf_sha256(shared, "", crypto_b64_encode("example session v1"), 32);
}

fn main(): void {
    let alice_secret = crypto_x25519_keygen();
    let alice_public = crypto_x25519_public(alice_secret);

    let bob_secret = crypto_x25519_keygen();
    let bob_public = crypto_x25519_public(bob_secret);

    let alice_key = session_key(alice_secret, bob_public);
    let bob_key = session_key(bob_secret, alice_public);

    println(alice_key.len, alice_key == bob_key);

    // A public key of the wrong size is refused.
    println(session_key(alice_secret, "AAAA").len);
}
```

A native build prints:

```
44 true
0
```

Encrypting and decrypting. The key is 32 random bytes. The nonce is 24 fresh random bytes, cut from another 32 with HKDF, and it is sent with the message.

```tide check
import "std/crypto";

fn fresh_nonce(): string {
    return crypto_hkdf_sha256(crypto_x25519_keygen(), "", "", 24);
}

fn main(): void {
    let key = crypto_x25519_keygen();
    let nonce = fresh_nonce();
    let header = crypto_b64_encode("record 17");

    let sealed = crypto_xchacha20poly1305_seal(key, nonce, "attack at dawn", header);
    println(crypto_last_ok());

    let opened = crypto_xchacha20poly1305_open(key, nonce, sealed, header);
    println(crypto_last_ok(), opened);

    // The wrong additional data, or the wrong key, opens nothing.
    let wrong = crypto_xchacha20poly1305_open(key, nonce, sealed, crypto_b64_encode("record 18"));
    println(crypto_last_ok(), wrong.len);

    let other = crypto_xchacha20poly1305_open(crypto_x25519_keygen(), nonce, sealed, header);
    println(crypto_last_ok(), other.len);

    // A nonce of the wrong size is refused before anything is encrypted.
    let bad = crypto_xchacha20poly1305_seal(key, "AAAA", "attack at dawn", header);
    println(crypto_last_ok(), bad.len);
}
```

A native build prints:

```
true
true attack at dawn
false 0
false 0
false 0
```

The byte builder puts binary fields together. Here a counter and a label become the additional data of a message.

```tide check
import "std/crypto";

fn main(): void {
    crypto_buf_reset();
    crypto_buf_push_u32_be(1);
    crypto_buf_push_u64_be(2 as i64);
    crypto_buf_push_str("hi");
    println(crypto_buf_push_b64("aGVsbG8="));

    let packed = crypto_buf_finish_b64();
    println(packed);
    println(crypto_b64_decode(packed).len);
    println(crypto_buf_finish_b64().len);
}
```

A native build prints:

```
true
AAAAAQAAAAAAAAACaGloZWxsbw==
19
0
```
