# BatchScope

[Run the simulator](https://samyak39.github.io/batchscope.html) · [Scheduling engine](engine.mjs) · [Tests](test.mjs)

**Can higher throughput mean fewer users get a fast first token?** On the bundled burst workload, switching from static to continuous batching raises throughput by about 35% but reduces the share meeting a 350 ms first-token goal. Replay the queue, then sweep 18 policy and batch-size combinations to find out why.

## Reproduce the experiment

Use Node.js 22+ and Python 3 for the optional local web server. There are no packages to install.

```sh
git clone https://github.com/samyak39/batchscope.git
cd batchscope
node cli.mjs > run.json
npm start
```

Open [localhost:8080](http://127.0.0.1:8080). Select a request to inspect latency. Drag the replay cursor to see the running count, queue and reserved memory. Change a parameter and compare all three policies against the same workload.

### Seed 73 · 64 synthetic requests · 8 slots · 8,192 KV tokens

| Policy | Output tokens/s | p95 first token | Within 350 ms | Peak KV tokens |
| --- | ---: | ---: | ---: | ---: |
| Static | 699.65 | 4,393 ms | 14.1% | 4,568 |
| Continuous | 941.19 | 1,975 ms | 12.5% | 6,021 |
| Shortest first | 921.27 | 2,285 ms | 46.9% | 6,879 |

Each policy generates the same 4,703 output tokens. The 95th percentile describes the slow end of the distribution. A tight goal measures a different part of it. All times and throughput here are **simulated**. No GPU was benchmarked.

## Bring a workload

Save a JSON array of requests as `jobs.json`. Times are milliseconds from the beginning of the run. IDs are unique strings. Counts are positive integers.

```json
[
  {"id":"long","arrival":0,"input":1800,"output":240},
  {"id":"chat","arrival":3,"input":120,"output":25},
  {"id":"follow-up","arrival":56,"input":580,"output":65}
]
```

```sh
printf '%s\n' '{"slots":4,"capacity":4096,"chunk":128,"policy":"continuous","target":200}' > schedule.json
node cli.mjs jobs.json schedule.json > comparison.json
```

The report includes the selected configuration, per-request times, rejected IDs and a six-size sweep for each policy. A rejection exits with code 1 after printing the report. Malformed workloads exit with code 2.

## Simulator design

- An event loop jumps over idle time and admits jobs at iteration boundaries. Requests reserve input plus known output length in KV tokens until they finish. Oversized jobs are rejected. The queue head blocks smaller jobs when the remaining capacity is insufficient.
- **Static** fills a new batch only after all active jobs finish. **Continuous** refills open slots between iterations. **Shortest first** is a length-aware oracle, with priority for jobs waiting at least two seconds. Real completion lengths are typically unknown.
- Each active request consumes a prefill chunk or emits one token per iteration. Default duration in ms is `3 + 0.035 × prefill tokens + 0.38 × decoding requests`. All active requests share the iteration clock.
- TTFT includes queueing, prefill and the first decode step. Throughput and slot occupancy include idle time. Percentiles use nearest rank on completed requests. Rejected jobs count against the goal.
- Limits are 300 jobs, 90,000 aggregate request steps and 5 MiB per browser import. The UI validates against its smallest chunk. The engine omits real hardware calibration, preemption, memory fragmentation, prefix caching and network delays.

## Verify and build

`npm test` covers hand-calculated timings, queue behavior, CLI failures and conservation of work across 36 seeded configurations. `npm run build` produces a portable `batchscope.html`. `npm run test:browser` exercises the compiled interface in Chrome. Override `CHROME_BIN` as needed.

The project draws on scheduling ideas from [vLLM](https://github.com/vllm-project/vllm) and simulation work in [Microsoft Vidur](https://github.com/microsoft/vidur). Its small timing model is designed for inspecting trade-offs.
