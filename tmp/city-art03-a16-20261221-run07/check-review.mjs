import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const browser = await chromium.launch({headless:true})
try {
  const page = await browser.newPage({viewport:{width:1040,height:920},deviceScaleFactor:1})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
  await page.goto(new URL('review.html',import.meta.url).href)
  const baselines = new Set(["600-north","360-north","540-north","600-south","360-south","600-mixed","360-mixed","600-partial","360-partial"])
  const sizes = {"north":[600,540,483,480,361,360],"south":[641,600,540,463,462,444,361,360],"mixed":[600,540,484,483,390,360],"partial":[600,540,360],"swap":[600,360]}
  await page.selectOption('#size','361')
  await page.selectOption('#layout','south')
  assert.equal(await page.inputValue('#size'),'361')
  await page.selectOption('#layout','mixed')
  assert.equal(await page.inputValue('#size'),'600')
  for (const [layout,heights] of Object.entries(sizes)) for (const height of heights) {
    await page.selectOption('#layout',layout)
    assert.deepEqual(await page.locator('#size option').evaluateAll(opts=>opts.map(o=>Number(o.value))),heights)
    await page.selectOption('#size',String(height))
    await page.locator('img').evaluate(img=>img.decode())
    assert.equal(await page.locator('img').getAttribute('src'), layout === 'swap' ? height+'-north-swap/city.png' : height+'-'+layout+'-register/city.png')
    assert.deepEqual(await page.locator('img').evaluate(img=>[img.naturalWidth,img.naturalHeight]),[960,height])
    assert.deepEqual(await page.locator('canvas').boundingBox(),await page.locator('img').boundingBox())
    assert.match(await page.textContent('#details'), /默认倍率 .*楼名 .*等级 .*城门到底栏/)
    const counts=[]
    for(const name of ['types','plates','roads','walls','paving'])await page.uncheck('#'+name)
    for(const name of ['none','types','plates','roads','walls','paving']){
      if(name!=='none')await page.check('#'+name)
      counts.push(await page.locator('canvas').evaluate(c=>{
        const buf=c.getContext('2d').getImageData(0,0,c.width,c.height).data
        let pixels=0
        for(let i=3;i<buf.length;i+=4)if(buf[i])pixels++
        return pixels
      }))
    }
    assert.equal(counts[0],0)
    assert.ok(counts.slice(1).every((n,i)=>n>counts[i]))
    const id = height + '-' + layout
    assert.equal(await page.locator('#before').isVisible(), baselines.has(id))
    if (baselines.has(id)) {
      const current = await page.getAttribute('#frame','src')
      await page.click('#before')
      await page.locator('img').evaluate(img => img.decode())
      assert.equal(await page.getAttribute('#frame','src'), 'before-' + id + '/city.png')
      assert.equal(await page.getAttribute('#raw','href'), 'before-' + id + '/city.png')
      assert.deepEqual(await page.locator('img').evaluate(img => [img.naturalWidth,img.naturalHeight]),[960,height])
      assert.equal(await page.locator('#walls').isDisabled(),true)
      assert.ok(await page.locator('canvas').evaluate(c => c.getContext('2d').getImageData(0,0,c.width,c.height).data.every(x=>!x)))
      await page.click('#after')
      await page.locator('img').evaluate(img => img.decode())
      assert.equal(await page.getAttribute('#frame','src'),current)
      assert.equal(await page.locator('#walls').isChecked(),true)
      assert.equal(await page.locator('#walls').isEnabled(),true)
    }
    console.log(layout,height,counts,await page.locator('#details').textContent())
  }
  await page.setViewportSize({width:390,height:750})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
