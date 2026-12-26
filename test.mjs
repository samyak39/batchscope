import test from 'node:test'
import assert from 'node:assert/strict'
import {workload,simulate,sweep,quantile,policies} from './engine.mjs'

const request = (id,output=1,arrival=0,input=1)=>({id,arrival,input,output})
const timing = {overhead:1,prefill:1,decode:1,chunk:2,slots:2}
test('computes exact prefill, TTFT and end time by hand',()=>{
  const {finished:[r],metrics}=simulate([request('a',2,7,3)],timing)
  assert.deepEqual([r.start,r.prefilled,r.first,r.end],[7,12,14,16])
  assert.equal(r.ttft,7)
  assert.equal(r.latency,9)
  assert.equal(metrics.throughput,125)
  assert.equal(metrics.occupancy,9/32)
})
test('static waits for the slowest member while continuous refills',()=>{
  const input=[request('a',8),request('b'),request('c',1,1)]
  const run=policy=>simulate(input,{...timing,policy}).finished
  const a=run('static'), b=run('continuous')
  assert.equal(a[2].start,a[0].end)
  assert.equal(b[2].start,b[1].end)
  assert.ok(b[2].start<b[0].end)
})
test('one job exactly fits and oversize jobs miss the target',()=>{
  const r=simulate([request('fit'),request('large',2)],{capacity:2})
  assert.deepEqual(r.rejected,['large'])
  assert.equal(r.metrics.peak,2)
  assert.equal(r.metrics.within,.5)
})
test('all rejected is a finite empty run',()=>{
  const r=simulate([request('a')],{capacity:1})
  assert.deepEqual(r.timeline,[])
  assert.ok(Object.values(r.metrics).every(n=>n===0))
})
test('shortest uses known lengths and ages old requests',()=>{
  const jobs=[request('a',2),request('b',9,1),request('c',1,2)]
  const opts={...timing,slots:1,policy:'shortest'}
  const regular=simulate(jobs,opts).finished
  assert.ok(regular[2].start<regular[1].start)
  const aged=simulate(jobs,{...opts,overhead:1000}).finished
  assert.ok(aged[1].start<aged[2].start)
})
test('does not skip blocked head under FIFO',()=>{
  const jobs=[request('a',6),request('b',4),request('c')]
  const [a,b,c]=simulate(jobs,{slots:3,capacity:9}).finished
  assert.equal(b.start,a.end)
  assert.equal(c.start,b.start)
})
test('percentiles use nearest rank without mutating input',()=>{
  const data=[5,1,3,2,4]
  assert.equal(quantile(data,.95),5)
  assert.equal(quantile(data,.5),3)
  assert.equal(data[0],5)
})
test('workloads are deterministic and independent of scheduling',()=>{
  const jobs=workload()
  assert.notDeepEqual(jobs,workload('burst',74))
  assert.equal(simulate(jobs).metrics.outputTokens,4703)
  assert.deepEqual(jobs,workload())
})
test('compact sweep agrees with full simulation for every configuration',()=>{
  const jobs=workload('chat',91,16)
  const runs=sweep(jobs)
  assert.equal(runs.length,18)
  for(const {slots,policy,throughput} of runs)
    assert.equal(simulate(jobs,{slots,policy}).metrics.throughput,throughput)
})
test('conserves work and respects slot, time and memory bounds over 36 runs',()=>{
  for(const policy of policies) for(let seed=1;seed<=12;seed++) {
    const jobs=workload('burst',seed,18)
    const r=simulate(jobs,{slots:seed,policy,capacity:1024})
    assert.equal(r.rejected.length+r.finished.length,jobs.length)
    assert.ok(r.metrics.occupancy<=1+1e-12)
    assert.ok(r.timeline.every(s=>s.active<=seed&&s.active>0&&s.used<=1024&&s.t<s.end))
    for(const j of r.finished) {
      assert.ok(j.arrival<=j.start&&j.start<j.prefilled&&j.prefilled<j.first&&j.first<=j.end)
      assert.equal(j.read,j.input)
      assert.equal(j.written,j.output)
    }
  }
})
test('invalid parameters cannot create an unbounded loop',()=>{
  for(const opts of [{chunk:0},{slots:1.2},{overhead:-1},{decode:Infinity},{policy:'invalid'}])
    assert.throws(()=>simulate([request('x')],opts))
  assert.throws(()=>simulate([request('x',90001)]),/steps/)
  assert.throws(()=>simulate([request('x'),request('x')]),/unique/)
  assert.throws(()=>simulate([]))
})

// Command-line checks use an isolated input directory for each test.
import {spawnSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('CLI prints a report even when the configured gate fails',t=>{
  const dir=mkdtempSync(join(tmpdir(),'benchmark-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const input=join(dir,'input.json'), settings=join(dir,'config.json')
  writeFileSync(input,JSON.stringify(workload()))
  writeFileSync(settings,JSON.stringify({"capacity": 1}))
  const run=(...args)=>spawnSync(process.execPath,['cli.mjs',input,...args],{encoding:'utf8'})
  assert.equal(run().status,0)
  const fail=run(settings)
  assert.equal(fail.status,1)
  assert.ok(JSON.parse(fail.stdout))
  writeFileSync(input,'{invalid')
  assert.equal(run().status,2)
})
