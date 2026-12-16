import{chromium}from'playwright';import{readFile,writeFile}from'node:fs/promises';
const root='.local-test-assets/dual-real/',browser=await chromium.launch({channel:'chrome',args:['--enable-precise-memory-info']});
try{
const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.route('**/api/**',r=>r.abort());
await page.route('**/__dual-real',r=>r.fulfill({body:'<div id="v" style="width:1000px;height:650px"></div>',contentType:'text/html'}));
await page.route('**/__asset/*',async r=>r.fulfill({body:await readFile(root+new URL(r.request().url()).pathname.split('/').at(-1))}));
await page.goto('http://127.0.0.1:5175/__dual-real');
const validation=await page.evaluate(async()=>{
const{SplatMesh}=await import('@sparkjsdev/spark').catch(()=>import('/node_modules/.vite/deps/@sparkjsdev_spark.js'));
const get=async k=>(await fetch('/__asset/'+k)).arrayBuffer();
const photo=new Uint8Array(await get('photo_colors')),painting=new Uint8Array(await get('painting_colors'));
const a=new SplatMesh({fileBytes:await get('spz'),fileName:'scene.spz'}),b=new SplatMesh({fileBytes:await get('painting_spz'),fileName:'painting.spz'});await Promise.all([a.initialized,b.initialized]);
let geometryErrors=0,maxPhoto=0,maxPainting=0,bad=0,samples=[];const start=performance.now();
for(let i=0;i<a.numSplats;i++){
const raw=a.packedSplats.getSplat(i); const x={center:raw.center.clone(),scales:raw.scales.clone(),quaternion:raw.quaternion.clone(),opacity:raw.opacity,color:raw.color.clone()}; const y=b.packedSplats.getSplat(i);
if(!x.center.equals(y.center)||!x.scales.equals(y.scales)||!x.quaternion.equals(y.quaternion)||x.opacity!==y.opacity)geometryErrors++;
if(Math.abs(x.color.r-photo[i*4]/255)>.01){bad++;if(samples.length<8)samples.push({i,alpha:x.opacity,color:x.color.toArray(),table:Array.from(photo.slice(i*4,i*4+4))});} for(let c=0;c<3;c++){const key=['r','g','b'][c];maxPhoto=Math.max(maxPhoto,Math.abs(x.color[key]-photo[i*4+c]/255));maxPainting=Math.max(maxPainting,Math.abs(y.color[key]-painting[i*4+c]/255));}
}
const result={bad,samples,count:a.numSplats,otherCount:b.numSplats,geometryErrors,maxPhoto,maxPainting,validationMs:performance.now()-start};a.dispose();b.dispose();
const{initViewer}=await import('/src/viewer.js');globalThis.v=initViewer(document.querySelector('#v'),{diagnostics:true});
const manifest=await(await fetch('/__asset/appearance_manifest')).json(),metadata=await(await fetch('/__asset/metadata')).json();
globalThis.data={manifest,photo,painting,baseHash:manifest.files['scene.spz'].sha256};globalThis.metadata=metadata;
await v.loadScene(new Blob([await get('spz')]),metadata,'',data);return result;
});
await page.evaluate(()=>v.setAppearanceBase(0));await page.waitForTimeout(500);await page.screenshot({path:root+'dual-photo.png'});
await page.evaluate(()=>v.setAppearanceBase(1));await page.waitForTimeout(500);await page.screenshot({path:root+'dual-painting.png'});
await page.evaluate(()=>{v.startDemo();});await page.waitForTimeout(8000);const demoStats=await page.evaluate(()=>v.getPerformanceSnapshot());await page.evaluate(()=>{v.stopDemo();v.resetCamera();v.setCrossing(true)});
const box=await page.locator('canvas').boundingBox();let picked=null;for(const y of [.25,.45,.65,.85]){for(const x of [.15,.35,.55,.75,.9]){await page.mouse.click(box.x+box.width*x,box.y+box.height*y);if(await page.evaluate(()=>v.getCrossingRegions().length)){picked=[box.x+box.width*x,box.y+box.height*y];break;}}if(await page.evaluate(()=>v.getCrossingRegions().length))break;}await page.waitForTimeout(350);
 if(!picked)throw Error('No real surface hit');
 for(let i=0;i<18;i++)await page.mouse.click(...picked);
 if(await page.evaluate(()=>v.getCrossingRegions().length)!==16)throw Error('Region limit failed');
 await page.evaluate(()=>v.undoCrossing());await page.waitForTimeout(350);
 if(await page.evaluate(()=>v.getCrossingRegions().length)!==15)throw Error('Undo failed');
 await page.evaluate(()=>v.clearCrossing());await page.waitForTimeout(350);
 if(await page.evaluate(()=>v.getCrossingRegions().length)!==0)throw Error('Clear failed');
 await page.mouse.click(...picked);await page.waitForTimeout(300);
 const anchored=await page.evaluate(()=>v.getCrossingRegions().map(r=>r.centerLocal));
 await page.mouse.move(box.x+500,box.y+325);await page.mouse.down();await page.mouse.move(box.x+663,box.y+325,{steps:12});await page.mouse.up();await page.mouse.wheel(0,200);
 await page.evaluate(()=>{document.querySelector('#v').style.width='800px';v.resizeViewer()});await page.waitForTimeout(300);
 const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:2,mobile:false});await page.evaluate(()=>v.resizeViewer());
 const after=await page.evaluate(()=>v.getCrossingRegions().map(r=>r.centerLocal));
 if(JSON.stringify(anchored)!==JSON.stringify(after))throw Error('Region moved');

const stats=await page.evaluate(()=>({...v.getPerformanceSnapshot(),regions:v.getCrossingRegions(),heap:performance.memory?.usedJSHeapSize}));
await page.screenshot({path:root+'crossing.png'}); await cdp.send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false}); await page.evaluate(()=>{document.querySelector('#v').style.width='1000px';v.resizeViewer()});await page.waitForTimeout(150); for(const [key,name] of [['spz','native-photo'],['painting_spz','native-painting']]){await page.evaluate(async key=>v.loadScene(await(await fetch('/__asset/'+key)).blob(),metadata),key);await page.waitForTimeout(300);await page.screenshot({path:root+name+'.png'});}
const endpointPixels=await page.evaluate(async()=>{
 const results={}; for(const name of ['photo','painting']){
 const images=await Promise.all(['dual-','native-'].map(async prefix=>createImageBitmap(await(await fetch('/__asset/'+prefix+name+'.png')).blob())));
 if(images[0].width!==images[1].width || images[0].height!==images[1].height)throw Error('Endpoint viewports differ');
 const canvas=document.createElement('canvas');canvas.width=images[0].width;canvas.height=images[0].height;const ctx=canvas.getContext('2d');
 ctx.drawImage(images[0],0,0);const a=ctx.getImageData(0,0,canvas.width,canvas.height).data;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(images[1],0,0);const b=ctx.getImageData(0,0,canvas.width,canvas.height).data;
 let sum=0,max=0,over=0;for(let i=0;i<a.length;i++){if(i%4===3)continue;const d=Math.abs(a[i]-b[i]);sum+=d;max=Math.max(max,d);if(d>2)over++;}results[name]={meanAbsoluteChannelDifference:sum/(a.length/4*3),maxChannelDifference:max,fractionOverTwo:over/(a.length/4*3)};
 images.forEach(i=>i.close());
 }return results;
 });
 const result={validation,endpointPixels,demoStats,stats,anchoredAfterRotationZoomResizeDpr:JSON.stringify(anchored)===JSON.stringify(after),testedRegionLimit:16,errors};await writeFile(root+'report.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
await page.evaluate(()=>v.dispose());
}finally{await browser.close()}
