import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
// From the checkout: node trace-atlas.mjs <web-mobile> <fresh directory>.
const source = readFileSync(new URL('./landscape-corners-2828.mjs', import.meta.url))
if (createHash('sha256').update(source).digest('hex') !== '5fcde4b003d86454d38d5d4174db5a6c0f9e59773fcecbf195ab430f94608371') throw Error('runner drift')
const original = source.toString().replaceAll('\r\n','\n')
const part = (a,b) => original.slice(original.indexOf(a),original.indexOf(b,original.indexOf(a)))
const middle = "  await snap('minimum', minimum)"
const setup = (part('/** #2828.', middle) + middle).replace('fileURLToPath(import.meta.url)',JSON.stringify(fileURLToPath(import.meta.url)))
const launch = part('async function run(layout, webPath, outPath)', '    for (const height of heights) await collect(')
async function record(page, out, row, data, height, settle, PNG, readFileSync, path, sha) {
  const info = await page.evaluate(() => {
    const cc = window.cc
    const p = cc.director.getScene().getComponentInChildren('CityPanelView')
    const icon = p.mainCityIcon
    const snapshots = icon.getComponentsInChildren(cc.Sprite).map(s => {
      const f=s.spriteFrame
      return [s.node.name, f?.name, f?.texture?.width, f?.texture?.height, f?.rect?.x, f?.rect?.y, f?.uv, f?.packable, s.node.worldPosition]
    })
    const gl = document.querySelector('canvas').getContext('webgl2') || document.querySelector('canvas').getContext('webgl')
    const gpu = gl.getExtension('WEBGL_debug_renderer_info')
    return {snapshots, renderer: gpu && gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL)}
  })
  const comparisons = []
  for (const shot of row.shots) {
    const file = path.join(process.cwd(), 'tmp/city-art04-a16-20261223-run02', 'corners-' + data.layout, shot.screenshot)
    const raw = PNG.sync.read(readFileSync(file)).data
    const current = PNG.sync.read(readFileSync(path.join(out, shot.screenshot))).data
    let count=0
    for (let y=106;y<=214;y++) for(let x=438;x<=552;x++) {
      const pos=(y*960+x)*4
      if(raw.readUInt32LE(pos)!==current.readUInt32LE(pos)) count++
    }
    comparisons.push(count)
  }
  row.trace = {info,comparisons}
  console.log(path.basename(out), comparisons.join('/'), JSON.stringify(info.snapshots.map(a => a.slice(0,6))))
}
const script = setup + '\n await (' + record.toString() + ')(page,out,row,data,height,settle,PNG,readFileSync,path,sha)\n}\n' + launch + `
    for(let i=0;i<8;i++) {
      const dir=path.join(out, String(i))
      mkdirSync(dir)
      await collect(page,runtime,fixture,data,dir,540)
    }
    assert(!audit.blocked.length && !runtime.errors.length)
  } finally {
    await context?.close()
    await browser?.close()
    data.cleanup=!browser?.isConnected()
    data.status='DIAGNOSTIC_ONLY'
    writeFileSync(path.join(out,'trace.json'),JSON.stringify(data,null,2),{flag:'wx'})
  }
}
await run('north', ...process.argv.slice(2))`
await import('data:text/javascript;base64,' + Buffer.from(script).toString('base64'))
