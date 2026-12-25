# Windows local resource sample

2026-12-26 JST · Node 24.21.0 · one Windows machine with about 8 GiB of physical RAM. Run `node config/team-relay/bench.mts`. The benchmark creates a loopback HTTPS service, two ephemeral signers and a single keep-alive agent in one process. A sender submits a 1,024-byte random opaque frame, a receiver polls and verifies the bytes then acknowledges. Forty such cycles give 120 timed requests after registration. Samples exclude E2EE, SQLite, UI, normal client polling intervals and network distance.

| Metric | Initial run | After binding enrollment to server startup |
|---|---:|---:|
| 120 requests, elapsed | 260.87 ms | 142.47 ms |
| Per-request p50 / p95 | 1.869 / 2.986 ms | 1.024 / 1.647 ms |
| Combined process CPU time | 313 ms | 140 ms |
| Combined RSS start / end | 69,464,064 / 72,884,224 B | 75,694,080 / 79,400,960 B |
| Combined peak RSS | 72,888,320 B | 79,405,056 B |

These are short local bursts taken under variable background load. No improvement or sustained throughput can be inferred from the difference. The service refused excess calls with 429 and Retry-After 1. The client succeeded again after 1,050 ms. A separate standalone CLI trial also returned 429 then 200. The per-second fixed window can roll over during a burst.

## Enforced limits

| Boundary | Limit |
|---|---|
| HTTPS | 96 sockets, 16 active requests, 4 KiB headers, 5 s header and 10 s request timeout, 10 s socket timeout |
| Requests | 512 per second globally, 128 per device per second, fixed 1 s windows, 20,000 live nonces |
| Rooms | 16 active hosts, up to 40 candidate peers per host, existing Team limit 32 admitted members |
| Body | 3 MiB send, 1,024 bytes other operations. Frame ≤2 MiB + 48 bytes before base64 |
| Retention | ≤32 queued frames and ≤6 MiB encoded per direction per peer, ≤64 MiB encoded across the process. Unacknowledged frame TTL 15 s, idle lease 30 s. Expiry checked during routing and swept every second |
| Poll | ≤64 frames, ≤4 MiB JSON, round-robin starting peer. Each endpoint polls at 50–1,000 ms intervals plus network time. A host polls one shared inbox for its whole team |
| Client | 8 concurrent outbound sockets per active API pool, 2 free keep-alive sockets. At most 32 pending sends and twice the max binary frame size queued per peer, plus existing channel limits |

Encoded payload limits do not cap total RSS. JSON parsing, TLS, native buffers and simultaneous requests incur additional cost. At idle one host and 32 members would normally generate roughly 33 polls/s before retries, excluding sends and acknowledgements. Activity fan-out, slow readers and simultaneous reconnects require system-level tests under real quotas. No 32-user load, soak, WAN, battery or enterprise capacity claim is made.
