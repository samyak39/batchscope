import {readFileSync} from 'node:fs'
import {workload,simulate,sweep} from './engine.mjs'

try {
  const [path,settings]=process.argv.slice(2)
  const read=f=>JSON.parse(readFileSync(f,'utf8'))
  const jobs=path?read(path):workload()
  const config=settings?read(settings):{}
  const {metrics,finished,rejected,config:resolved}=simulate(jobs,config,false)
  console.log(JSON.stringify({config:resolved,metrics,finished,rejected,sweep:sweep(jobs,config)},null,2))
  if(rejected.length) process.exitCode=1
} catch(e) {
  console.error(e.message)
  process.exitCode=2
}
