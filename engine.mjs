/** Deterministic, virtual-time decoder simulator. Times are ms, memory in KV tokens. */
export const defaults = {
  slots: 8, capacity: 8192, chunk: 256, overhead: 3, prefill: 0.035, decode: 0.38,
  policy: 'continuous', target: 350
}
export const policies = ['static', 'continuous', 'shortest']
export function random(seed) {
  let state = seed >>> 0
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296)
}

export function workload(profile = 'burst', seed = 73, count = 64) {
  const rand = random(seed)
  let time = 0
  return Array.from({length: count}, (_, i) => {
    const isLong = profile === 'long' || (profile === 'burst' && rand() < 0.18)
    time += profile === 'burst' ? (i && i % 16 === 0 ? 500 : 16 * rand()) : 38 + rand() * 110
    return {id: 'R' + String(i + 1).padStart(3,'0'), arrival: Math.floor(time),
      input: Math.round(45 + rand() * (isLong ? 1430 : 390)),
      output: Math.round(12 + rand() * (isLong ? 285 : 85))}
  })
}
export function quantile(values, fraction) {
  if (!values.length) return 0
  const sorted = [...values].sort((a,b) => a-b)
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]
}

export function simulate(input, options = {}, record = true) {
  const cfg = {...defaults, ...options}
  if (!policies.includes(cfg.policy)) throw Error('Unknown policy')
  for (const key of ['slots','capacity','chunk','overhead','prefill','decode','target']) {
    const n = cfg[key]
    if (!Number.isFinite(n) || n <= 0 || n > 1e7) throw Error('Invalid ' + key)
  }
  for (const key of ['slots','capacity','chunk']) {
    if (!Number.isInteger(cfg[key])) throw Error('Expected whole ' + key)
  }
  if (!Array.isArray(input) || !input.length || input.length > 300) throw Error('Use 1–300 requests.')
  const ids = new Set()
  let steps = 0
  const requests = input.map(({id, arrival, input, output}, index) => {
    if (typeof id !== 'string' || !id.trim() || id.length > 80 || ids.has(id)) throw Error('Use unique string IDs.')
    ids.add(id)
    if (![arrival,input,output].every(Number.isSafeInteger) || arrival < 0 || arrival > 1e8 ||
        input < 1 || output < 1 || input + output > 1e6) throw Error('Invalid token count or arrival for ' + id)
    steps += output + Math.ceil(input / cfg.chunk)
    return {id, arrival, input, output, index, reserved: input + output, read: 0, written: 0}
  }).sort((a,b)=>a.arrival-b.arrival || a.index-b.index)
  if (steps > 90000) throw Error('Workload exceeds 90,000 steps. Reduce tokens or request count.')
  const pending = requests.filter(r=>r.reserved <= cfg.capacity)
  const rejected = requests.filter(r=>r.reserved > cfg.capacity).map(r=>r.id)
  let now = 0, next = 0, active = [], peak = 0, seatTime = 0
  const waiting = [], timeline = [], finished = []
  while (next < pending.length || active.length || waiting.length) {
    if (!waiting.length && !active.length) now = Math.max(now, pending[next].arrival)
    while (next < pending.length && pending[next].arrival <= now) waiting.push(pending[next++])
    // Reserve each request's full KV allocation before it enters the batch.
    let used = active.reduce((s,r)=>s+r.reserved,0)
    if (cfg.policy !== 'static' || !active.length) {
      if (cfg.policy === 'shortest') {
        // Known-length oracle with starvation protection after two seconds.
        const cost = r => now-r.arrival >= 2000 ? r.arrival-now : r.output + r.input*cfg.prefill/cfg.overhead
        waiting.sort((a,b)=>cost(a)-cost(b)||a.index-b.index)
      }
      while (active.length < cfg.slots && waiting.length) {
        if (used + waiting[0].reserved > cfg.capacity) break
        const r = waiting.shift()
        r.start = now
        used += r.reserved
        active.push(r)
      }
    }
    peak = Math.max(peak, used)
    let tokens = 0, decoding = 0
    for (const r of active) {
      if (r.read < r.input) {
        const size = Math.min(cfg.chunk,r.input-r.read)
        tokens += size
        r.read += size
      } else {
        decoding++
        r.written++
      }
    }
    const duration = cfg.overhead + tokens*cfg.prefill + decoding*cfg.decode
    if (record) timeline.push({t:now,end:now+duration,active:active.length,used,waiting:waiting.length})
    seatTime += active.length * duration
    now += duration
    active = active.filter(r=>{
      if (r.read === r.input && r.prefilled === undefined) r.prefilled = now
      if (r.written === 1) r.first = now
      if (r.written < r.output) return true
      r.end = now
      r.ttft = r.first - r.arrival
      r.latency = now - r.arrival
      finished.push(r)
      return false
    })
  }
  const tokens = finished.reduce((s,r)=>s+r.output,0)
  return {config:cfg, timeline, finished:finished.sort((a,b)=>a.index-b.index), rejected,
    metrics:{duration:now, outputTokens:tokens, throughput:now ? tokens*1000/now : 0,
      ttft95:quantile(finished.map(r=>r.ttft),.95), p95:quantile(finished.map(r=>r.latency),.95),
      occupancy:now ? seatTime/(cfg.slots*now) : 0, peak,
      within:finished.filter(r=>r.ttft<=cfg.target).length/requests.length}}
}

export function sweep(requests, config = {}) {
  return policies.flatMap(policy => [1, 2, 4, 8, 16, 32].map(slots=>{
    const result = simulate(requests,{...config,policy,slots},false)
    return {policy,slots,...result.metrics,rejected:result.rejected.length}
  }))
}
