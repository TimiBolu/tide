package tidehttp

import "core:os"
import "core:path/filepath"
import "core:strings"

// ============================================================================
// Static File Serving (with MIME types, path-traversal guard, and SPA fallback)
// ============================================================================

@(private = "file")
_mime_for_ext :: proc(p: string) -> string {
	ext := strings.to_lower(filepath.ext(p), context.temp_allocator)
	switch ext {
	case ".html", ".htm": return "text/html; charset=utf-8"
	case ".js", ".mjs":   return "application/javascript; charset=utf-8"
	case ".css":          return "text/css; charset=utf-8"
	case ".json":         return "application/json; charset=utf-8"
	case ".svg":          return "image/svg+xml"
	case ".png":          return "image/png"
	case ".jpg", ".jpeg": return "image/jpeg"
	case ".gif":          return "image/gif"
	case ".ico":          return "image/x-icon"
	case ".woff":         return "font/woff"
	case ".woff2":        return "font/woff2"
	case ".ttf":          return "font/ttf"
	case ".txt":          return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}

// Serve a static file from `root_dir` matching `g_req.path`.
// Blocks directory traversal (`..`) and falls back to `index.html` for SPA routes.
res_static_dir :: proc(req_id: i32, root_dir: string) -> bool {
	if req_id <= 0 || !g_req.active do return false
	if g_req.method != "GET" && g_req.method != "HEAD" do return false

	rel := strings.trim_left(g_req.path, "/")
	if strings.contains(rel, "..") {
		res_error(req_id, 400, "invalid path")
		return true
	}
	if len(rel) == 0 {
		rel = "index.html"
	}

	ta := context.temp_allocator
	candidate := filepath.join({root_dir, rel}, ta)
	// The body is kept until the response is sent, so read it into the request arena.
	data, ok := os.read_entire_file(candidate, req_allocator())
	if !ok {
		// SPA fallback to index.html if path has no file extension
		if len(filepath.ext(rel)) == 0 {
			fallback := filepath.join({root_dir, "index.html"}, ta)
			data, ok = os.read_entire_file(fallback, req_allocator())
			if ok {
				candidate = fallback
			}
		}
	}
	if !ok do return false

	g_req.status = 200
	g_req.resp_body = string(data)
	g_req.resp_ctype = _mime_for_ext(candidate)
	g_req.sent = true
	return true
}
