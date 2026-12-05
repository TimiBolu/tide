package tidetina

import tina "tide:tina"
import "core:mem"
import "core:os"
import "core:time"

// ============================================================================
// Tide -> Tina Concurrency Runtime Bridge
// Zero-allocation post-boot, thread-per-core Shards, Generational Handles
// ============================================================================

MAX_ISOLATE_TYPES :: 16
MAX_BOOT_CHILDREN :: 16
STATE_SLOTS :: 8

TideIsolateState :: struct {
	type_id: i32,
	_pad:    i32,
	regs:    [STATE_SLOTS]i64,
}

TideEnvelope :: struct {
	tag:     i32,
	_pad:    i32,
	sender:  i64,
	payload: i64,
}

TIDE_MSG_TAG :: tina.Message_Tag(tina.USER_MESSAGE_TAG_BASE + 1)

TideInitFn :: proc(arg: i64) -> i32
TideHandlerFn :: proc(sender: i64, tag: i32, payload: i64, self_handle: i64) -> i32

TideTypeEntry :: struct {
	active:     bool,
	max_slots:  i32,
	init_fn:    TideInitFn,
	handler_fn: TideHandlerFn,
}

@(private = "file")
_g_types: [MAX_ISOLATE_TYPES]TideTypeEntry

@(private = "file")
_g_type_count: i32 = 0

@(private = "file")
_g_boot_children: [MAX_BOOT_CHILDREN]i32

@(private = "file")
_g_boot_child_count: i32 = 0

@(thread_local)
_tl_current_state: ^TideIsolateState

@(private = "file")
_to_transition :: #force_inline proc(code: i32) -> tina.Isolate_Transition {
	switch code {
	case 1:
		return tina.ISOLATE_TRANSITION_DONE
	case 2:
		return tina.transition_to_crash(.None)
	case:
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}
}

@(private = "file")
_make_init_trampoline :: proc($TYPE_ID: int) -> tina.Init_Handler {
	return proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
		st := tina.self_as(TideIsolateState, self_raw)
		st.type_id = i32(TYPE_ID)
		prev_state := _tl_current_state
		_tl_current_state = st
		defer _tl_current_state = prev_state

		arg_val: i64 = 0
		if len(args) >= size_of(i64) {
			mem.copy(&arg_val, raw_data(args), size_of(i64))
		}
		fn := _g_types[TYPE_ID].init_fn
		if fn != nil {
			return _to_transition(fn(arg_val))
		}
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}
}

@(private = "file")
_make_handler_trampoline :: proc($TYPE_ID: int) -> tina.Handler_Fn {
	return proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
		st := tina.self_as(TideIsolateState, self_raw)
		prev_state := _tl_current_state
		_tl_current_state = st
		defer _tl_current_state = prev_state

		fn := _g_types[TYPE_ID].handler_fn
		if fn == nil {
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
		sender := i64(u64(message.user.source))
		tag: i32 = i32(message.tag) - i32(tina.USER_MESSAGE_TAG_BASE)
		payload: i64 = 0
		if message.tag == TIDE_MSG_TAG && message.user.payload_size >= size_of(TideEnvelope) {
			env := tina.payload_as(TideEnvelope, message.user.payload[:])
			tag = env.tag
			if env.sender != 0 {
				sender = env.sender
			}
			payload = env.payload
		}
		self_h := i64(u64(tina.ctx_self_handle()))
		return _to_transition(fn(sender, tag, payload, self_h))
	}
}

@(private = "file")
_init_trampolines := [MAX_ISOLATE_TYPES]tina.Init_Handler {
	_make_init_trampoline(0),
	_make_init_trampoline(1),
	_make_init_trampoline(2),
	_make_init_trampoline(3),
	_make_init_trampoline(4),
	_make_init_trampoline(5),
	_make_init_trampoline(6),
	_make_init_trampoline(7),
	_make_init_trampoline(8),
	_make_init_trampoline(9),
	_make_init_trampoline(10),
	_make_init_trampoline(11),
	_make_init_trampoline(12),
	_make_init_trampoline(13),
	_make_init_trampoline(14),
	_make_init_trampoline(15),
}

@(private = "file")
_handler_trampolines := [MAX_ISOLATE_TYPES]tina.Handler_Fn {
	_make_handler_trampoline(0),
	_make_handler_trampoline(1),
	_make_handler_trampoline(2),
	_make_handler_trampoline(3),
	_make_handler_trampoline(4),
	_make_handler_trampoline(5),
	_make_handler_trampoline(6),
	_make_handler_trampoline(7),
	_make_handler_trampoline(8),
	_make_handler_trampoline(9),
	_make_handler_trampoline(10),
	_make_handler_trampoline(11),
	_make_handler_trampoline(12),
	_make_handler_trampoline(13),
	_make_handler_trampoline(14),
	_make_handler_trampoline(15),
}

tina_register :: proc(
	type_id: i32,
	max_slots: i32,
	init_fn: TideInitFn,
	handler_fn: TideHandlerFn,
) {
	if type_id < 0 || type_id >= MAX_ISOLATE_TYPES do return
	_g_types[type_id] = TideTypeEntry {
		active     = true,
		max_slots  = max_slots > 0 ? max_slots : 16,
		init_fn    = init_fn,
		handler_fn = handler_fn,
	}
	if type_id + 1 > _g_type_count {
		_g_type_count = type_id + 1
	}
}

tina_boot_child :: proc(type_id: i32) {
	if _g_boot_child_count >= MAX_BOOT_CHILDREN do return
	_g_boot_children[_g_boot_child_count] = type_id
	_g_boot_child_count += 1
}

tina_start :: proc(shard_count: i32) {
	n_shards := shard_count > 0 ? int(shard_count) : 1
	if n_shards > 8 do n_shards = 8

	type_descs: [MAX_ISOLATE_TYPES]tina.IsolateTypeDescriptor
	for i in 0 ..< int(_g_type_count) {
		slots := _g_types[i].active ? int(_g_types[i].max_slots) : 1
		type_descs[i] = tina.IsolateTypeDescriptor {
			id                = tina.Isolate_Type_Id(i),
			slot_count        = slots,
			stride            = size_of(TideIsolateState),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _init_trampolines[i],
			handler_fn        = _handler_trampolines[i],
			mailbox_capacity  = 64,
		}
	}

	children: [MAX_BOOT_CHILDREN]tina.Child_Spec
	for i in 0 ..< int(_g_boot_child_count) {
		children[i] = tina.Static_Child_Spec {
			type_id      = tina.Isolate_Type_Id(_g_boot_children[i]),
			restart_type = .temporary,
		}
	}

	root_group := tina.Group_Spec {
		strategy                = .One_For_One,
		restart_count_max       = 8,
		window_duration_ticks   = 5_000,
		children                = children[:_g_boot_child_count],
		child_count_dynamic_max = 64,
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
		types                     = type_descs[:_g_type_count],
		shard_specs               = shard_specs[:n_shards],
		timer_resolution_ns       = 1_000_000,
		pool_slot_count           = 4096,
		timer_entry_count         = 1024,
		log_ring_size             = 65536,
		default_ring_size         = 16,
		scratch_memory_size       = 65536,
		fd_table_slot_count       = 16,
		fd_entry_size             = size_of(tina.FD_Entry),
		supervision_groups_max    = 4,
		reactor_buffer_slot_count = 16,
		reactor_buffer_slot_size  = 4096,
		staging_slot_count        = 16,
		staging_slot_size         = 1024,
		transfer_slot_count       = 16,
		transfer_slot_size        = 4096,
		shutdown_timeout_ms       = 1_000,
	}

	tina.tina_start(&spec)
}

tina_self :: proc() -> i64 {
	return i64(u64(tina.ctx_self_handle()))
}

tina_spawn :: proc(type_id: i32, arg: i64) -> i64 {
	spec := tina.Spawn_Spec {
		group_id     = 0,
		type_id      = tina.Isolate_Type_Id(type_id),
		restart_type = .temporary,
		args_size    = u8(size_of(i64)),
	}
	v := arg
	mem.copy(raw_data(spec.args_payload[:]), &v, size_of(i64))
	res := tina.ctx_spawn(spec)
	switch h in res {
	case tina.Isolate_Handle:
		return i64(u64(h))
	case tina.Spawn_Error:
		return 0
	}
	return 0
}

tina_send :: proc(target: i64, tag: i32, payload: i64) -> i32 {
	env := TideEnvelope {
		tag     = tag,
		sender  = i64(u64(tina.ctx_self_handle())),
		payload = payload,
	}
	handle := tina.Isolate_Handle(u64(target))
	res := tina.ctx_send(handle, TIDE_MSG_TAG, &env)
	if res == .ok do return 0
	return -1
}

tina_timer_ms :: proc(delay_ms: i32, tag: i32) {
	msg_tag := tina.Message_Tag(u16(tina.USER_MESSAGE_TAG_BASE) + u16(tag))
	tina.ctx_register_timer(u64(delay_ms) * 1_000_000, msg_tag)
}

tina_now_ns :: proc() -> i64 {
	return time.to_unix_nanoseconds(time.now())
}

tina_state_get :: proc(slot: i32) -> i64 {
	if _tl_current_state == nil || slot < 0 || slot >= STATE_SLOTS do return 0
	return _tl_current_state.regs[slot]
}

tina_state_set :: proc(slot: i32, val: i64) {
	if _tl_current_state == nil || slot < 0 || slot >= STATE_SLOTS do return
	_tl_current_state.regs[slot] = val
}

tina_exit :: proc(code: i32) {
	os.exit(int(code))
}
