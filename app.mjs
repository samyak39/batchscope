import {workload,simulate,sweep,defaults,policies,quantile} from './engine.mjs'
import {$,escape as esc,numberText as fmt,percent as pct,stat,bind} from './common.mjs'

let config={...defaults}, seed=73, jobs=workload(), runs, current, offset=0, selected=0, animation
const names={static:'Static batch',continuous:'Continuous',shortest:'Shortest first'}
const controls=[
  ['slots','Batch slots',1,32,1],['capacity','KV tokens',1024,32768,1024],
  ['chunk','Prefill chunk',32,1024,32],['target','TTFT goal (ms)',50,5000,50]
]
const ms=n=>fmt(n)+' ms'
const seconds=n=>(n/1000).toFixed(2)+'s'
const pageSize=14
$('sliders').innerHTML=controls.map(([key,label,min,max,step])=>`<label class="control">
  <span class="spread">${label}<output id="v-${key}"></output></span>
  <input aria-label="${label}" type="range" id="${key}" min="${min}" max="${max}" step="${step}"></label>`).join('')
for(const [key] of controls) $(key).oninput=()=>{config[key]=+$(key).value; run()}

function position() {
  const fraction=+$('cursor').value/1000
  const time=current.metrics.duration*fraction
  const frame=current.timeline.find(t=>t.t<=time&&time<t.end)
  $('plot').style.setProperty('--cursor',pct(fraction))
  $('clock').textContent=seconds(time)
  $('frame').innerHTML=`<span>Running <b>${frame?.active??0} / ${config.slots}</b></span>
    <span>Waiting <b>${frame?.waiting??0}</b></span>
    <span>KV reserved <b>${fmt(frame?.used??0)} / ${fmt(config.capacity)}</b></span>`
}
function stop() {
  cancelAnimationFrame(animation)
  animation=null
  $('play').textContent='▶ Replay'
}
$('play').onclick=()=>{
  if(animation) return stop()
  const start=performance.now()
  $('play').textContent='Ⅱ Pause'
  function tick(now) {
    const progress=Math.min(1000,(now-start)/10)
    $('cursor').value=progress
    position()
    if(progress<1000) animation=requestAnimationFrame(tick)
    else stop()
  }
  animation=requestAnimationFrame(tick)
}
$('cursor').oninput=()=>{stop();position()}

function timeline() {
  const {finished, metrics:m}=current
  const chunk=finished.slice(offset,offset+pageSize)
  const block=(a,b,color)=>b>a ? `<i style="left:${100*a/m.duration}%;width:${100*(b-a)/m.duration}%;background:${color}"></i>` : ''
  $('plot').innerHTML=`<div class="scale"><small>ID</small><div class="row mono">${[0,1,2,3,4].map(i=>'<span>'+seconds(m.duration*i/4)+'</span>').join('')}</div></div>`+
    chunk.map((r,i)=>`<button class="request mono ${i===selected?'selected':''}" data-job="${i}" title="${esc(r.id)} · ${ms(r.latency)}">
    <span>${esc(r.id.slice(0,6))}</span><span class="track">${block(r.arrival,r.start,'#52637d')}${block(r.start,r.prefilled,'#bf9bff')}${block(r.prefilled,r.end,'var(--accent)')}</span></button>`).join('')
  const r=chunk[selected]
  $('chosen').textContent=r?`${r.id} · ${r.input} in / ${r.output} out · first token ${ms(r.ttft)} · total ${ms(r.latency)}`:'No requests fit. Increase KV capacity.'
  $('page').textContent=chunk.length?`${offset+1}–${offset+chunk.length} of ${finished.length}`:'0 of 0'
  $('prev').disabled=!offset
  $('next').disabled=offset+pageSize>=finished.length
  $('play').disabled=!finished.length
  position()
}
$('plot').onclick=e=>{
  const button=e.target.closest('[data-job]')
  if(button){ selected=+button.dataset.job; timeline(); $('plot').querySelector('.selected').focus({preventScroll:true}) }
}
$('prev').onclick=()=>{offset-=pageSize;selected=0;timeline()}
$('next').onclick=()=>{offset+=pageSize;selected=0;timeline()}
$('policies').onclick=e=>{if(e.target.dataset.policy){config.policy=e.target.dataset.policy;run()}}

function run() {
  stop()
  offset=selected=0
  $('result').hidden=true
  const slot=simulate(jobs,config)
  current=slot
  runs=policies.map(policy=>policy===config.policy?slot:simulate(jobs,{...config,policy},false))
  const m=current.metrics
  $('policies').innerHTML=policies.map(k=>`<button class="${k===config.policy?'on':''}" aria-pressed="${k===config.policy}" data-policy="${k}">${names[k]}</button>`).join('')
  $('total').textContent=jobs.length+' jobs'
  for (const [key] of controls) { $(key).value=config[key]; $('v-'+key).textContent=fmt(config[key]) }
  $('stats').innerHTML=stat('Throughput',fmt(m.throughput),'output tokens / s','accent')+
    stat('p95 first token',current.finished.length?ms(m.ttft95):'—','from request arrival')+
    stat('Slot occupancy',pct(m.occupancy),'time-weighted average')+
    stat('Within goal',pct(m.within),current.rejected.length+' rejected of '+jobs.length,current.rejected.length?'bad':'')
  timeline()
  $('comparison').innerHTML=`<table><thead><tr><th>Policy</th><th>Tokens/s</th><th>p95 first token</th><th>p95 total</th><th>Within goal</th></tr></thead><tbody>${runs.map(({config:c,metrics:m,finished})=>`<tr class="${config.policy===c.policy?'accent':''}"><td>${names[c.policy]}</td><td>${fmt(m.throughput)}</td><td>${finished.length?ms(m.ttft95):'—'}</td><td>${finished.length?ms(m.p95):'—'}</td><td>${pct(m.within)}</td></tr>`).join('')}</tbody></table>`
  const max=Math.max(1,...runs.map(r=>r.metrics.duration))
  $('dist').innerHTML=runs.map(r=>{
    const qs=[.5,.95,.99].map(q=>quantile(r.finished.map(j=>j.latency),q))
    return `<div><div class="spread"><small>${names[r.config.policy]}</small><span class="mono">${r.finished.length?qs.map(ms).join(' / '):'—'}</span></div>
      <div class="lane">${[2,1,0].map(i=>`<i style="width:${pct(qs[i]/max)};opacity:${[1,.57,.25][i]}"></i>`).join('')}</div></div>`
  }).join('')
}
$('tune').onclick=()=>{
  const grid=sweep(jobs,config)
  const best=grid.sort((a,b)=>b.within-a.within||b.throughput-a.throughput)[0]
  $('result').hidden=false
  $('result').innerHTML=best.rejected===jobs.length?'Increase KV capacity to admit a request.':
    `<p>Highest share within ${ms(config.target)} (ties by throughput) · <b>${names[best.policy]} / ${best.slots} slots</b> · ${pct(best.within)} within goal, ${fmt(best.throughput)} tokens/s.</p>
    <button id="apply" style="margin-top:12px">Apply configuration</button>`
  if($('apply')) $('apply').onclick=()=>{config={...config,policy:best.policy,slots:best.slots};run()}
}
function generate() {
  $('custom')?.remove()
  jobs=workload($('work').value,seed)
  $('shuffle').disabled=false
  $('seed').textContent='Seed '+seed
  run()
}
$('work').onchange=generate
$('shuffle').onclick=()=>{seed++;generate()}
bind('batchscope',()=>workload(),(data,name)=>{
  simulate(data,{...config,chunk:32},false)
  jobs=data
  $('custom')?.remove()
  const opt=new Option('Imported requests','custom',false,true)
  opt.id='custom'
  $('work').append(opt)
  $('seed').textContent=name.slice(0,22)
  $('shuffle').disabled=true
  run()
},()=>{seed=73;config={...defaults};$('work').value='burst';$('cursor').value=360;generate()},
  ()=>({requests:jobs,selected:config,results:runs.map(({timeline,...r})=>r),sweep:sweep(jobs,config)}))
run()
