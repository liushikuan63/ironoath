import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const root=process.cwd(),out=path.resolve(process.env.CITYART2764_OUT);
const rows=[
 {file:'annotated-960x360.png',title:'960 × 360 · minimum viewport · default zoom 0.6'},
 {file:'annotated-960x600.png',title:'960 × 600 · design viewport · default zoom 0.95'},
 {file:'annotated-1440x900.png',title:'1440 × 900 · wide design viewport · logical content 960 × 600 · default zoom 0.95'},
];
const loaded=rows.map(x=>({...x,bytes:readFileSync(path.join(out,x.file)).toString('base64')}));
const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:2200},deviceScaleFactor:1});
await page.setContent('<canvas id="sheet"></canvas>');
const result=await page.evaluate(async rows=>{
 const images=await Promise.all(rows.map(row=>new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve({row,image});image.onerror=reject;image.src='data:image/png;base64,'+row.bytes})));
 const header=56,gap=24,width=1440,height=images.reduce((n,x)=>n+header+x.image.naturalHeight,0)+gap*(images.length-1);
 const canvas=document.querySelector('#sheet');canvas.width=width;canvas.height=height;const c=canvas.getContext('2d');c.fillStyle='#171a20';c.fillRect(0,0,width,height);let y=0;
 for(const {row,image} of images){c.fillStyle='#252b33';c.fillRect(0,y,width,header);c.fillStyle='#f4ead6';c.font='bold 24px Arial,sans-serif';c.textBaseline='middle';c.fillText(row.title,28,y+header/2);y+=header;c.drawImage(image,(width-image.naturalWidth)/2,y);y+=image.naturalHeight+gap;}
 return {width,height,dataUrl:canvas.toDataURL('image/png'),panels:images.map(x=>({file:x.row.file,width:x.image.naturalWidth,height:x.image.naturalHeight,title:x.row.title}))};
},loaded);
const b64=result.dataUrl.slice(result.dataUrl.indexOf(',')+1);const outPath=path.join(out,'CITY-ART-03-layout-review-sheet.png');writeFileSync(outPath,Buffer.from(b64,'base64'));await browser.close();console.log(JSON.stringify({path:path.relative(root,outPath),width:result.width,height:result.height,panels:result.panels},null,2));
