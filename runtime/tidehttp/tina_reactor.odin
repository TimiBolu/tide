package tidehttp

import tina "tide:tina"
import "core:fmt"
import "core:mem"
import "core:net"
import "core:strings"
import "core:sync"
import "core:time"

// ============================================================================
// Tide HTTP/1.1 Thread-per-Core Reactor (Powered by Tina)
// - 1 OS thread per Shard (kqueue / io_uring / IOCP)
// - SO_REUSEPORT listener per Shard (kernel load-balancing, zero accept lock)
// - Pre-allocated Grand Arena (zero malloc on the hot request path)
// - HTTP/1.1 Keep-Alive connection reuse inside ConnIsolate
// ============================================================================

@(private = "file")
HTTP_LISTENER_TYPE :: tina.Isolate_Type_Id(0)

@(private = "file")
HTTP_CONN_TYPE :: tina.Isolate_Type_Id(1)

@(private = "file")
HttpHandlerFn :: proc(req_id: i32)

@(private = "file")
g_tina_handler: HttpHandlerFn

@(private = "file")
g_tina_addr: [4]u8

@(private = "file")
g_tina_port: u16

@(private = "file")
ListenerIsolate :: struct {
	listen_fd: tina.FD_Handle,
}

@(private = "file")
ConnInitArgs :: struct {
	client_fd: tina.FD_Handle,
}

@(private = "file")
ConnIsolate :: struct {
	fd:         tina.FD_Handle,
	keep_alive: bool,
}

@(private = "file")
_listener_init :: proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
	self := tina.self_as(ListenerIsolate, self_raw)

	fd, serr := tina.ctx_socket(.AF_INET, .STREAM, .TCP)
	if serr != .None {
		return tina.transition_to_crash(.None)
	}
	self.listen_fd = fd

	_ = tina.ctx_setsockopt(fd, .SOL_SOCKET, .SO_REUSEADDR, true)
	_ = tina.ctx_setsockopt(fd, .SOL_SOCKET, .SO_REUSEPORT, true)

	bind_addr := tina.Socket_Address_Inet4 {
		address = g_tina_addr,
		port    = g_tina_port,
	}
	if berr := tina.ctx_bind(fd, bind_addr); berr != .None {
		_ = tina.ctx_close_fd(fd)
		return tina.transition_to_crash(.None)
	}
	if lerr := tina.ctx_listen(fd, 4096); lerr != .None {
		_ = tina.ctx_close_fd(fd)
		return tina.transition_to_crash(.None)
	}

	if tina.ctx_submit_io(tina.IoOp_Accept{listen_fd = fd}) != .ok {
		return tina.transition_to_crash(.None)
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private = "file")
_listener_handler :: proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
	self := tina.self_as(ListenerIsolate, self_raw)

	if message.tag == tina.IO_TAG_ACCEPT_COMPLETE {
		if message.io.result >= 0 && message.io.fd != tina.FD_HANDLE_NONE {
			client_fd := message.io.fd
			init_args := ConnInitArgs{client_fd = client_fd}
			spec := tina.Spawn_Spec {
				group_id     = 0,
				type_id      = HTTP_CONN_TYPE,
				restart_type = .temporary,
				args_size    = u8(size_of(ConnInitArgs)),
				handoff_mode = .Full,
				handoff_fd   = client_fd,
			}
			mem.copy(raw_data(spec.args_payload[:]), &init_args, size_of(ConnInitArgs))
			res := tina.ctx_spawn(spec)
			if _, ok := res.(tina.Spawn_Error); ok {
				_ = tina.ctx_close_fd(client_fd)
			}
		}
		if tina.ctx_submit_io(tina.IoOp_Accept{listen_fd = self.listen_fd}) != .ok {
			return tina.transition_to_crash(.None)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO
	}

	return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
}

@(private = "file")
_conn_init :: proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
	self := tina.self_as(ConnIsolate, self_raw)
	conn := tina.payload_as(ConnInitArgs, args)
	self.fd = conn.client_fd
	self.keep_alive = true

	if self.fd == tina.FD_HANDLE_NONE {
		return tina.ISOLATE_TRANSITION_DONE
	}

	_ = tina.ctx_setsockopt(self.fd, .IPPROTO_TCP, .TCP_NODELAY, true)
	if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 4096}) != .ok {
		_ = tina.ctx_close_fd(self.fd)
		return tina.ISOLATE_TRANSITION_DONE
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private = "file")
_conn_close :: #force_inline proc(self: ^ConnIsolate) -> tina.Isolate_Transition {
	if self.fd != tina.FD_HANDLE_NONE {
		if tina.ctx_submit_io(tina.IoOp_Close{fd = self.fd}) == .ok {
			self.fd = tina.FD_HANDLE_NONE
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}
		_ = tina.ctx_close_fd(self.fd)
		self.fd = tina.FD_HANDLE_NONE
	}
	return tina.ISOLATE_TRANSITION_DONE
}

@(private = "file")
_conn_handler :: proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
	self := tina.self_as(ConnIsolate, self_raw)

	switch message.tag {
	case tina.IO_TAG_RECV_COMPLETE:
		if message.io.result <= 0 {
			return _conn_close(self)
		}

		data := tina.ctx_read_io_slot(message.io.buffer_index, u32(message.io.result))
		raw := string(data)
		ta := context.temp_allocator

		sync.atomic_add(&g_server.req_count, 1)

		g_req = Request_State {
			started_at = time.now(),
			headers    = make(map[string]string, 16, ta),
			params     = make(map[string]string, 8, ta),
			query_map  = make(map[string]string, 8, ta),
			status     = 404,
			resp_body  = `{"error":"not found"}`,
			resp_ctype = "application/json",
			active     = true,
		}

		parse_raw_http(raw, &g_req, ta)

		conn_hdr := g_req.headers["connection"] or_else ""
		self.keep_alive = !strings.equal_fold(conn_hdr, "close")

		if g_tina_handler != nil {
			g_tina_handler(1)
		}

		conn_str := self.keep_alive ? "keep-alive" : "close"
		reason := status_reason(g_req.status)
		send_slot := tina.ctx_claim_send_slot()
		resp := fmt.bprintf(
			send_slot,
			"HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nAccess-Control-Allow-Origin: *\r\nConnection: %s\r\n\r\n%s",
			g_req.status,
			reason,
			g_req.resp_ctype,
			len(g_req.resp_body),
			conn_str,
			g_req.resp_body,
		)
		g_req.active = false

		if tina.ctx_io_send_staged(self.fd, u32(len(resp))) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_SEND_COMPLETE:
		if message.io.result < 0 || !self.keep_alive {
			return _conn_close(self)
		}
		if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 4096}) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_CLOSE_COMPLETE:
		return tina.ISOLATE_TRANSITION_DONE

	case:
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}
}

serve :: proc(host: string, port: i32, shards: i32, handler: HttpHandlerFn) {
	ip4, ok := net.parse_ip4_address(host)
	if !ok {
		fmt.eprintfln("[tide/http] invalid IPv4 host: %s", host)
		return
	}

	g_tina_addr = [4]u8{ip4[0], ip4[1], ip4[2], ip4[3]}
	g_tina_port = u16(port)
	g_tina_handler = handler

	g_server = Server_State {
		started_at = time.now(),
		req_count  = 0,
		active     = true,
	}

	n_shards := shards > 0 ? int(shards) : 1
	if n_shards > 8 do n_shards = 8

	max_conns_per_shard :: 1024

	types := [2]tina.IsolateTypeDescriptor {
		{
			id                = HTTP_LISTENER_TYPE,
			slot_count        = 1,
			stride            = size_of(ListenerIsolate),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _listener_init,
			handler_fn        = _listener_handler,
			mailbox_capacity  = 16,
		},
		{
			id                = HTTP_CONN_TYPE,
			slot_count        = max_conns_per_shard,
			stride            = size_of(ConnIsolate),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _conn_init,
			handler_fn        = _conn_handler,
			mailbox_capacity  = 16,
		},
	}

	children := [1]tina.Child_Spec {
		tina.Static_Child_Spec{type_id = HTTP_LISTENER_TYPE, restart_type = .permanent},
	}

	root_group := tina.Group_Spec {
		strategy                = .One_For_One,
		restart_count_max       = 16,
		window_duration_ticks   = 5_000,
		children                = children[:],
		child_count_dynamic_max = max_conns_per_shard,
	}

	shard_specs: [8]tina.ShardSpec
	for s in 0 ..< n_shards {
		shard_specs[s] = tina.ShardSpec {
			shard_id    = tina.Shard_Id(s),
			root_group  = root_group,
			target_core = -1,
		}
	}

	spec := tina.SystemSpec {
		quarantine_policy = .Quarantine,
		watchdog = tina.Watchdog_Config {
			check_interval_ms       = 500,
			shard_restart_window_ms = 30_000,
			shard_restart_max       = 3,
			phase_2_threshold       = 2,
		},
		shard_count               = u8(n_shards),
		types                     = types[:],
		shard_specs               = shard_specs[:n_shards],
		timer_resolution_ns       = 1_000_000,
		pool_slot_count           = 4096,
		timer_entry_count         = 256,
		log_ring_size             = 65536,
		default_ring_size         = 16,
		scratch_memory_size       = 65536,
		fd_table_slot_count       = max_conns_per_shard + 32,
		fd_entry_size             = size_of(tina.FD_Entry),
		supervision_groups_max    = 4,
		reactor_buffer_slot_count = max_conns_per_shard,
		reactor_buffer_slot_size  = 4096,
		staging_slot_count        = max_conns_per_shard,
		staging_slot_size         = 4096,
		transfer_slot_count       = 16,
		transfer_slot_size        = 4096,
		shutdown_timeout_ms       = 2_000,
	}

	fmt.printf(
		"[tide/http] Tina reactor listening on http://%s:%d (%d shard%s, %d conns/shard)\n",
		host,
		port,
		n_shards,
		n_shards == 1 ? "" : "s",
		max_conns_per_shard,
	)
	tina.tina_start(&spec)
}
