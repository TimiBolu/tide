package tidenet

import "core:net"
import "core:mem"
import "core:fmt"
import "core:strings"

// Simple handle table for TCP sockets (zero raw pointers exposed to Tide)
MAX_SOCKETS :: 256

@(private)
sockets: [MAX_SOCKETS]net.TCP_Socket
@(private)
socket_used: [MAX_SOCKETS]bool

@(private)
alloc_handle :: proc(s: net.TCP_Socket) -> i32 {
    for i in 0..<MAX_SOCKETS {
        if !socket_used[i] {
            socket_used[i] = true
            sockets[i] = s
            return i32(i)
        }
    }
    net.close(s)
    return -1
}

listen :: proc(host: string, port: i32) -> i32 {
    addr, ok := net.parse_ip4_address(host)
    if !ok {
        return -1
    }
    ep := net.Endpoint{address = addr, port = int(port)}
    sock, err := net.listen_tcp(ep)
    if err != nil {
        return -1
    }
    return alloc_handle(sock)
}

accept :: proc(listener: i32) -> i32 {
    if listener < 0 || listener >= MAX_SOCKETS || !socket_used[listener] {
        return -1
    }
    client, _, err := net.accept_tcp(sockets[listener])
    if err != nil {
        return -1
    }
    return alloc_handle(client)
}

recv_bytes :: proc(client: i32, buf: ^[]u8) -> i32 {
    if client < 0 || client >= MAX_SOCKETS || !socket_used[client] {
        return -1
    }
    n, err := net.recv_tcp(sockets[client], buf^)
    if err != nil {
        return -1
    }
    return i32(n)
}

send_str :: proc(client: i32, data: string) -> i32 {
    if client < 0 || client >= MAX_SOCKETS || !socket_used[client] {
        return -1
    }
    n, err := net.send_tcp(sockets[client], transmute([]u8)data)
    if err != nil {
        return -1
    }
    return i32(n)
}

close_sock :: proc(sock: i32) {
    if sock < 0 || sock >= MAX_SOCKETS || !socket_used[sock] {
        return
    }
    net.close(sockets[sock])
    socket_used[sock] = false
}

bytes_as_str :: proc(buf: ^[]u8, n: i32) -> string {
    if n <= 0 {
        return ""
    }
    limit := min(int(n), len(buf^))
    return string(buf^[:limit])
}

str_cat :: proc(a: mem.Allocator, s1: string, s2: string) -> string {
    return strings.concatenate({s1, s2}, a)
}

int_to_str :: proc(a: mem.Allocator, n: i32) -> string {
    return fmt.aprintf("%d", n, allocator = a)
}
