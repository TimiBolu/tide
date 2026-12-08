package tideclient

import "base:runtime"
import "core:c"
import "core:strings"

// ============================================================================
// Tide HTTP/HTTPS Client (backed by system libcurl — full TLS, DNS & headers)
// ============================================================================

foreign import libcurl "system:curl"

CURL :: distinct rawptr
CURLcode :: distinct c.int
CURLoption :: distinct c.int
CURLINFO :: distinct c.int

curl_slist :: struct {
	data: cstring,
	next: ^curl_slist,
}

CURLOPT_URL            :: CURLoption(10002)
CURLOPT_WRITEDATA      :: CURLoption(10001)
CURLOPT_POSTFIELDS     :: CURLoption(10015)
CURLOPT_HTTPHEADER     :: CURLoption(10023)
CURLOPT_CUSTOMREQUEST  :: CURLoption(10036)
CURLOPT_FOLLOWLOCATION :: CURLoption(52)
CURLOPT_POSTFIELDSIZE  :: CURLoption(60)
CURLOPT_TIMEOUT_MS     :: CURLoption(155)
CURLOPT_CONNECTTIMEOUT_MS :: CURLoption(156)
CURLOPT_NOSIGNAL       :: CURLoption(99)
CURLOPT_WRITEFUNCTION  :: CURLoption(20011)
CURLOPT_UNIX_SOCKET_PATH :: CURLoption(10231)

CURLINFO_RESPONSE_CODE :: CURLINFO(0x200002)

@(default_calling_convention = "c")
foreign libcurl {
	curl_easy_init     :: proc() -> CURL ---
	curl_easy_reset    :: proc(handle: CURL) ---
	curl_easy_cleanup  :: proc(handle: CURL) ---
	curl_easy_perform  :: proc(handle: CURL) -> CURLcode ---
	curl_easy_strerror :: proc(code: CURLcode) -> cstring ---
	curl_easy_setopt   :: proc(handle: CURL, option: CURLoption, #c_vararg args: ..any) -> CURLcode ---
	curl_easy_getinfo  :: proc(handle: CURL, info: CURLINFO, #c_vararg args: ..any) -> CURLcode ---
	curl_slist_append  :: proc(list: ^curl_slist, str: cstring) -> ^curl_slist ---
	curl_slist_free_all :: proc(list: ^curl_slist) ---
}

@(private = "file", thread_local)
_tl_curl: CURL

@(private = "file", thread_local)
_tl_last_body: string

@(private = "file", thread_local)
_tl_last_error: string

@(private = "file")
_write_cb :: proc "c" (ptr: [^]u8, size: c.size_t, nmemb: c.size_t, userdata: rawptr) -> c.size_t {
	context = runtime.default_context()
	total := int(size * nmemb)
	if total <= 0 || userdata == nil do return 0
	b := cast(^strings.Builder)userdata
	strings.write_bytes(b, ptr[:total])
	return size * nmemb
}

@(private = "file")
_do_request :: proc(
	method: string,
	url: string,
	body: string,
	headers_nl: string,
	timeout_ms: i32,
	follow_redirects: bool,
	unix_socket: string,
) -> i32 {
	heap := runtime.default_allocator()
	if len(_tl_last_body) > 0 {
		delete(_tl_last_body, heap)
		_tl_last_body = ""
	}
	if len(_tl_last_error) > 0 {
		delete(_tl_last_error, heap)
		_tl_last_error = ""
	}

	if _tl_curl == nil {
		_tl_curl = curl_easy_init()
		if _tl_curl == nil {
			_tl_last_error = strings.clone("curl_easy_init failed", heap)
			return 0
		}
	} else {
		curl_easy_reset(_tl_curl)
	}
	h := _tl_curl

	c_url := strings.clone_to_cstring(url, heap)
	defer delete(c_url, heap)
	c_method := strings.clone_to_cstring(method, heap)
	defer delete(c_method, heap)

	resp_builder := strings.builder_make(heap)
	defer strings.builder_destroy(&resp_builder)

	curl_easy_setopt(h, CURLOPT_URL, c_url)
	curl_easy_setopt(h, CURLOPT_CUSTOMREQUEST, c_method)
	curl_easy_setopt(h, CURLOPT_FOLLOWLOCATION, c.long(follow_redirects ? 1 : 0))
	curl_easy_setopt(h, CURLOPT_NOSIGNAL, c.long(1))
	curl_easy_setopt(h, CURLOPT_WRITEFUNCTION, _write_cb)
	curl_easy_setopt(h, CURLOPT_WRITEDATA, rawptr(&resp_builder))

	c_sock: cstring = nil
	if len(unix_socket) > 0 {
		c_sock = strings.clone_to_cstring(unix_socket, heap)
		curl_easy_setopt(h, CURLOPT_UNIX_SOCKET_PATH, c_sock)
	}
	defer if c_sock != nil {
		delete(c_sock, heap)
	}

	t_ms := timeout_ms > 0 ? timeout_ms : 15000
	curl_easy_setopt(h, CURLOPT_TIMEOUT_MS, c.long(t_ms))
	curl_easy_setopt(h, CURLOPT_CONNECTTIMEOUT_MS, c.long(min(t_ms, 5000)))

	if len(body) > 0 {
		curl_easy_setopt(h, CURLOPT_POSTFIELDS, raw_data(body))
		curl_easy_setopt(h, CURLOPT_POSTFIELDSIZE, c.long(len(body)))
	}

	hdr_list: ^curl_slist = nil
	defer if hdr_list != nil {
		curl_slist_free_all(hdr_list)
	}
	if len(headers_nl) > 0 {
		lines := strings.split(headers_nl, "\n", heap)
		defer delete(lines, heap)
		for line in lines {
			trimmed := strings.trim_space(line)
			if len(trimmed) == 0 do continue
			c_hdr := strings.clone_to_cstring(trimmed, heap)
			hdr_list = curl_slist_append(hdr_list, c_hdr)
			delete(c_hdr, heap)
		}
		if hdr_list != nil {
			curl_easy_setopt(h, CURLOPT_HTTPHEADER, hdr_list)
		}
	}

	res := curl_easy_perform(h)
	if res != 0 {
		_tl_last_error = strings.clone(string(curl_easy_strerror(res)), heap)
		return 0
	}

	status_code: c.long = 0
	curl_easy_getinfo(h, CURLINFO_RESPONSE_CODE, &status_code)
	_tl_last_body = strings.clone(strings.to_string(resp_builder), heap)
	return i32(status_code)
}

request :: proc(
	method: string,
	url: string,
	body: string,
	headers_nl: string,
	timeout_ms: i32,
) -> i32 {
	return _do_request(method, url, body, headers_nl, timeout_ms, true, "")
}

request_no_redirect :: proc(
	method: string,
	url: string,
	body: string,
	headers_nl: string,
	timeout_ms: i32,
) -> i32 {
	return _do_request(method, url, body, headers_nl, timeout_ms, false, "")
}

unix_request :: proc(
	socket_path: string,
	method: string,
	path: string,
	body: string,
	headers_nl: string,
	timeout_ms: i32,
) -> i32 {
	url := strings.concatenate({"http://localhost", path}, context.temp_allocator)
	return _do_request(method, url, body, headers_nl, timeout_ms, false, socket_path)
}

get :: proc(url: string, headers_nl: string, timeout_ms: i32) -> i32 {
	return request("GET", url, "", headers_nl, timeout_ms)
}

post :: proc(url: string, body: string, headers_nl: string, timeout_ms: i32) -> i32 {
	return request("POST", url, body, headers_nl, timeout_ms)
}

// The next request frees and replaces both of these, so callers get a copy in scratch.
last_body :: proc() -> string {
	return strings.clone(_tl_last_body, context.temp_allocator)
}

last_error :: proc() -> string {
	return strings.clone(_tl_last_error, context.temp_allocator)
}
