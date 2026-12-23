// Check annotations separately from the captured game. Launch from the repository root.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
const base = fileURLToPath(new URL('.',import.meta.url))
const out = process.argv[2] || join(base,'annotations')
mkdirSync(out,{recursive:false})
const audit = JSON.parse(readFileSync(join(base,'layout-review.json')))
const report = {views:0,identified:0,labels:0,edges:0,images:[],errors:[]}
const browser = await chromium.launch({headless:true})
try {
  const page = await browser.newPage({viewport:{width:1080,height:1010},deviceScaleFactor:1})
  page.on('pageerror',e=>report.errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error') report.errors.push(m.text())})
  page.on('requestfailed',r=>report.errors.push(r.url()+' '+r.failure()?.errorText))
  await page.goto(pathToFileURL(join(base,'review.html')).href)
  const choice=(name,i)=>page.locator('#'+name+' button[value="'+i+'"]')
  const shot=async label=>{
    const path=join(out,label+'.png')
    await page.locator('main').screenshot({path})
    report.images.push(label+'.png')
  }
  const checkFrame=async height=>{
    const dims=await page.locator('#scene').evaluate(async img=>{
      await img.decode()
      return [img.naturalWidth,img.naturalHeight,img.width,img.height,img.src===document.getElementById('original').href]
    })
    assert.deepEqual(dims,[960,height,960,height,true])
  }
  for(const height of [360,540,600]) {
    await choice('heights',height).click()
    for (let index=0; index<5; index++) {
      await choice('versions',index).click()
      await choice('targets',-1).click()
      await checkFrame(height)
      const count=[1,5,6,6,6][index]
      const labels=await page.locator('.box b').evaluateAll(elements=>{
        const frame=document.querySelector('figure').getBoundingClientRect()
        return elements.map(el=>{
          const box=el.getBoundingClientRect()
          return {name:el.textContent,l:box.left-frame.left,t:box.top-frame.top,r:box.right-frame.left,b:box.bottom-frame.top}
        })
      })
      assert.equal(labels.length,index===0?1:count+1)
      for(const [i,l] of labels.entries()) {
        assert.ok(l.l>=0 && l.r<=960 && l.t>=0 && l.b<=height,JSON.stringify({height,index,l}))
        for (const other of labels.slice(i+1)) {
          assert.ok(l.l>=other.r || l.r<=other.l || l.b<=other.t || l.t>=other.b,JSON.stringify({height,index,l,other}))
        }
      }
      report.views++
      report.labels+=labels.length
      if (index===2) await shot('north-'+height)
      for(let t=0;t<6;t++) {
        const button=choice('targets',t)
        const disabled=index===0?t!==0:index===1 && t===3
        assert.equal(await button.isDisabled(),disabled)
        if (disabled) continue
        await button.click()
        assert.equal(await page.locator('.box').count(),t===5?2:1)
        const point=await page.locator('.pin').evaluate(el=>{
          const {x,y,width,height}=el.getBoundingClientRect()
          const frame=document.querySelector('figure').getBoundingClientRect()
          return [x+width/2-frame.left,y+height/2-frame.top].map(Math.round)
        })
        const source=await page.locator('#scene').getAttribute('src')
        const clicks=JSON.parse(readFileSync(join(base,source.replace('city.png','clicks.json'))))
        const expected=['main_city','barracks','warehouse','academy','farm','wall'][t]
        const record=clicks.find(c=>c.type===expected && c.part==='base')
        assert.equal(record.ok,true)
        assert.deepEqual(point,record.observed)
        if(index===2) {
          assert.equal(await page.locator('.dot').count(),t===0?3:0)
          assert.equal(await page.locator('.sample').count(),t===0?4:t===5?0:2)
          if(height===600 && t<5) await shot('building-'+t)
        }
        report.identified++
      }
      const edge=choice('targets',6)
      assert.equal(await edge.isDisabled(),index!==2)
      if(index===2) {
        await edge.click()
        const {samples}=audit.overlap.find(row=>row.height===height)
        for(const [i,sample] of samples.entries()) {
          await choice('points',i).click()
          const point=await page.locator('#zoomed').evaluate(async img=>{
            await img.decode()
            const f=img.parentNode.getBoundingClientRect(),r=img.getBoundingClientRect()
            return [(f.x+f.width/2-r.x)*img.naturalWidth/r.width,(f.y+f.height/2-r.y)*img.naturalHeight/r.height].map(Math.round)
          })
          assert.deepEqual(point,sample.point)
          assert.ok((await page.locator('#outcome').textContent()).includes(sample.selected?'选中'+(i===5?'马厩':'伐木场'):'未选中建筑'))
          if(height===540 && i===1)await shot('edge-540')
          report.edges++
        }
      }
      await page.uncheck('#markers')
      assert.ok(await page.locator('#marks').isHidden())
      assert.ok(await page.locator('#focus').isHidden())
      await page.check('#markers')
      assert.ok(await page.locator('#marks').isVisible())
    }
  }
  await page.keyboard.press('ArrowRight')
  assert.equal(await choice('versions',0).getAttribute('aria-pressed'),'true')
  await page.keyboard.press('ArrowLeft')
  assert.equal(await choice('versions',4).getAttribute('aria-pressed'),'true')
  await page.setViewportSize({width:390,height:844})
  await choice('versions',2).click()
  await choice('targets',6).click()
  await page.locator('#zoomed').evaluate(img=>img.decode())
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390)
  assert.deepEqual(report.errors,[])
  assert.deepEqual([report.views,report.identified,report.edges],[15,72,18])
  report.chromium=browser.version()
  writeFileSync(join(out,'viewer.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify(report))
} finally {
  await browser.close()
}
