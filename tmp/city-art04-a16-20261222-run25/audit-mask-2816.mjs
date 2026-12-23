// Run with Node 20 at checkout root, using the two archived web-mobile captures.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
const require=createRequire(resolve('package.json'))
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'))
const build=process.argv[2]
const {PNG}=require('./node_modules/playwright-core/lib/utilsBundle.js')
const inPNG=p=>PNG.sync.read(fs.readFileSync(p))
const keep=inPNG('client/assets/resources/ui/generated/buildings/building-main-city-v1.png')
function differences(folder,base,current) {
  const get=(dir,f)=>dir+'/'+folder+'/'+f
  const geometry=json(get(current,'geometry.json'))
  const [a,b]=[base,current].map(dir=>inPNG(get(dir,'city.png')))
  const {iconCorners:c}=geometry.buildings.find(b=>b.type==='main_city')
  const [ox,oy]=c[0], sx=512/(c[1][0]-ox),sy=512/(c[3][1]-oy)
  let outside=0, transparent=0, total=0, maxExternal=0,peak=0,nonSolid=0
  const points=[]
  for(let y=0;y<b.height;y++)for(let x=0;x<b.width;x++){
    let i=(y*b.width+x)*4
    const delta=Math.max(...[0,1,2,3].map(k=>Math.abs(a.data[i+k]-b.data[i+k])))
    const u=Math.floor((x+.5-ox)*sx), v=Math.floor((y+.5-oy)*sy)
    const off=Math.min(u,v,511-u,511-v)<0
    const alpha=off?0:keep.data[(512*v+u)*4+3]
    if(!alpha)maxExternal=Math.max(maxExternal,delta)
    if(delta<=2)continue
    if(off)outside++
    if(!off&&alpha===0)transparent++
    if(alpha<128){nonSolid++;if(points.length<6)points.push([x,y,u,v,delta,alpha])}
    total++;peak=Math.max(peak,delta)
  }
  return {folder,total,peak,outside,transparent,maxExternal,nonSolid,points}
}
const frames=[]
for(const folder of ["600-north-art","360-north-art","540-north-art","600-starter-art","360-starter-art","540-starter-art","360-mixed-wing","360-south-wing","540-mixed-wing","540-south-wing","600-mixed-wing","600-south-wing"]){
 assert.equal(fs.readFileSync(build+'/'+folder+'.exit','utf8').trim(),'0')
 const previous=json('tmp/city-art04-a16-20261222-run24/'+folder+'/geometry.json'),current=json(build+'/'+folder+'/geometry.json')
 assert.deepEqual(current.buildings.map(b=>[b.id,b.grid,b.level,b.iconCorners,b.plateCenter]),previous.buildings.map(b=>[b.id,b.grid,b.level,b.iconCorners,b.plateCenter]),folder)
 const diff=differences(folder,'tmp/city-art04-a16-20261222-run24',build)
 frames.push(diff)

}
assert.equal(frames.length,12)
assert.ok(frames.every(f=>f.total>0&&f.nonSolid===0&&f.maxExternal<=2))
console.log(JSON.stringify(frames,null,2))
