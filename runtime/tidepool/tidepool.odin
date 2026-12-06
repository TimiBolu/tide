package tidepool

import "base:runtime"
import "core:mem"
import "core:sync"

// ============================================================================
// Tide Reclaimable Scoped Pool Allocator (`pool name { ... }`)
//
// Unlike bump-only `arena`, a `pool` delegates Alloc/Resize/Free to the system
// allocator so long-lived `Map<K, V>` and `List<T>` structures reclaim memory
// immediately on resize/delete, while still freeing all live allocations
// deterministically when the `pool` scope exits.
// ============================================================================

Pool :: struct {
	backing: mem.Allocator,
	mu:      sync.Mutex,
	allocs:  map[rawptr]struct{},
}

init :: proc(p: ^Pool) {
	p.backing = runtime.default_allocator()
	p.allocs = make(map[rawptr]struct{}, 64, p.backing)
}

destroy :: proc(p: ^Pool) {
	sync.mutex_lock(&p.mu)
	defer sync.mutex_unlock(&p.mu)
	for ptr in p.allocs {
		mem.free(ptr, p.backing)
	}
	delete(p.allocs)
}

allocator :: proc(p: ^Pool) -> mem.Allocator {
	return mem.Allocator{
		procedure = _pool_proc,
		data      = p,
	}
}

@(private = "file")
_pool_proc :: proc(
	allocator_data: rawptr,
	mode: mem.Allocator_Mode,
	size, alignment: int,
	old_memory: rawptr,
	old_size: int,
	location := #caller_location,
) -> ([]byte, mem.Allocator_Error) {
	p := (^Pool)(allocator_data)
	switch mode {
	case .Alloc, .Alloc_Non_Zeroed:
		data, err := p.backing.procedure(p.backing.data, mode, size, alignment, old_memory, old_size, location)
		if err == nil && raw_data(data) != nil {
			sync.mutex_lock(&p.mu)
			p.allocs[raw_data(data)] = {}
			sync.mutex_unlock(&p.mu)
		}
		return data, err

	case .Free:
		if old_memory != nil {
			sync.mutex_lock(&p.mu)
			delete_key(&p.allocs, old_memory)
			sync.mutex_unlock(&p.mu)
		}
		return p.backing.procedure(p.backing.data, mode, size, alignment, old_memory, old_size, location)

	case .Free_All:
		sync.mutex_lock(&p.mu)
		for ptr in p.allocs {
			mem.free(ptr, p.backing)
		}
		clear(&p.allocs)
		sync.mutex_unlock(&p.mu)
		return nil, nil

	case .Resize, .Resize_Non_Zeroed:
		if old_memory != nil {
			sync.mutex_lock(&p.mu)
			delete_key(&p.allocs, old_memory)
			sync.mutex_unlock(&p.mu)
		}
		data, err := p.backing.procedure(p.backing.data, mode, size, alignment, old_memory, old_size, location)
		if err == nil && raw_data(data) != nil {
			sync.mutex_lock(&p.mu)
			p.allocs[raw_data(data)] = {}
			sync.mutex_unlock(&p.mu)
		}
		return data, err

	case .Query_Features:
		set := (^mem.Allocator_Mode_Set)(old_memory)
		if set != nil {
			set^ = {.Alloc, .Alloc_Non_Zeroed, .Free, .Free_All, .Resize, .Resize_Non_Zeroed, .Query_Features}
		}
		return nil, nil

	case .Query_Info:
		return nil, .Mode_Not_Implemented
	}
	return nil, nil
}
