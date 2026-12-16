import{test,expect}from'@playwright/test';
import{makeSceneFixture,metadataFixture}from'../fixtures.js';
test('shared geometry GPU path renders both endpoints and keeps camera',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/__dual',r=>r.fulfill({contentType:'text/html',body:'<div id="v" style="width:640px;height:480px"></div>'}));
 await page.route('**/__scene',r=>r.fulfill({body:makeSceneFixture()}));
 await page.goto('/__dual');
 await page.evaluate(async metadata=>{
 const{initViewer}=await import('/src/viewer.js');window.v=initViewer(document.querySelector('#v'));
 const photo=new Uint8Array(480),painting=new Uint8Array(480);
 for(let i=0;i<120;i++){photo.set([255,0,0,255],i*4);painting.set([0,0,255,255],i*4)}
 const dual={manifest:{gaussian_count:120,interaction:{default_radius:.3}},baseHash:'fixture',photo,painting};
 if(!await v.loadScene(await(await fetch('/__scene')).blob(),metadata,'',dual))throw Error('load failed');
 },metadataFixture());
 await expect.poll(()=>page.evaluate(()=>v.getViewState().ready)).toBe(true);
 const initial=await page.evaluate(()=>v.getViewState().position);
 await page.evaluate(()=>v.setAppearanceBase(0));await page.waitForTimeout(300);
 await page.evaluate(()=>v.setAppearanceBase(1));await page.waitForTimeout(300);
 expect(await page.evaluate(()=>v.getViewState().position)).toEqual(initial);
 await page.evaluate(()=>v.setCrossing(true));
 const box=await page.locator('canvas').boundingBox();const projection=await page.evaluate(()=>v.getViewState().projection);
 await page.mouse.click(box.x+box.width*(1-.66/2*projection[0])/2,box.y+box.height*(1+.54/2*projection[5])/2);
 await expect.poll(()=>page.evaluate(()=>v.getCrossingRegions().length)).toBe(1);
 const regions=await page.evaluate(()=>v.getCrossingRegions().map(r=>r.centerLocal));
 await page.mouse.move(box.x+320,box.y+240);await page.mouse.down();await page.mouse.move(box.x+420,box.y+250,{steps:8});await page.mouse.up();
 expect(await page.evaluate(()=>v.getCrossingRegions().map(r=>r.centerLocal))).toEqual(regions);
 await page.evaluate(()=>v.undoCrossing());await page.waitForTimeout(350);
 expect(await page.evaluate(()=>v.getCrossingRegions().length)).toBe(0);
 expect(errors).toEqual([]);
 await page.evaluate(()=>v.dispose());
});
import {createHash}from'node:crypto';
for (const rejection of [422,429]) test(`style submission ${rejection} stays visible and is never retried`,async({page})=>{
 const photoId='a'.repeat(32);let submits=0;
 await page.route('https://fonts.**/*',r=>r.abort());
 await page.route('**/api/**',r=>{
  const p=new URL(r.request().url()).pathname;
  if(p==='/api/health')return r.fulfill({json:{}});
  if(p==='/api/style/options')return r.fulfill({json:{enabled:true,gamma:{min:.3,max:.95,default:.75}}});
  if(p==='/api/realistic')return r.fulfill({body:Buffer.from('fixture'),contentType:'image/png'});
  if(p==='/api/generate')return r.fulfill({json:{job_id:photoId}});
  if(p.endsWith('/stylize')){submits++;return r.fulfill({status:rejection,json:{detail:'style rejected'}});}
  if(p===`/api/jobs/${photoId}`)return r.fulfill({json:{status:'completed',assets:{spz:`/api/assets/${photoId}/scene.spz`}}});
  return r.fulfill({status:410,json:{detail:'expired fixture'}});
 });
 await page.goto('/');
 await page.locator('#image-input').setInputFiles({name:'painting.png',mimeType:'image/png',buffer:Buffer.from('fixture')});
 await page.locator('#generate').click();
 await expect(page.locator('#style-state')).toContainText('古风未完成');
 await expect(page.locator('#original-branch')).toHaveAttribute('data-status','unavailable');
 expect(submits).toBe(1);
 await page.waitForTimeout(500);expect(submits).toBe(1);
 await page.reload();await page.waitForTimeout(500);expect(submits).toBe(1);
});
test('shared pipeline previews the photo immediately, submits once and restores GET-only',async({page})=>{
 const photoId='a'.repeat(32),styleId='b'.repeat(32),calls=[],spz=makeSceneFixture(),color=Buffer.alloc(480,128);
 let styleSubmits=0, styleReady=false, releaseGenerate; const generationGate=new Promise(resolve=>{releaseGenerate=resolve;});
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jV1sAAAAASUVORK5CYII=','base64');
 const names={'scene.spz':spz,'photo.bin':color,'painting.bin':color};
 await page.route('https://fonts.**/*',r=>r.abort());
 await page.route('**/src/main.js*',async r=>{const response=await r.fetch();await r.fulfill({response,body:`${await response.text()}\nglobalThis.__appearanceTest={get viewer(){return viewer;}};`});});
 await page.route('**/api/**',async r=>{
 const q=r.request(),p=new URL(q.url()).pathname;calls.push({method:q.method(),path:p});
 if(p==='/api/health')return r.fulfill({json:{model:'lyra2_dmd'}});
 if(p==='/api/style/options')return r.fulfill({json:{enabled:true,gamma:{min:.3,max:.95,default:.75}}});
 if(p==='/api/realistic')return r.fulfill({body:png,contentType:'image/png'});
 if(p==='/api/generate'){await generationGate;return r.fulfill({json:{job_id:photoId}});}
 if(p.endsWith('/stylize')){
   expect(p).toBe(`/api/jobs/${photoId}/stylize`);
   const form=await new Response(q.postDataBuffer(),{headers:{'content-type':q.headers()['content-type']}}).formData();
   expect(form.get('painting').name).toBe('painting.png');
   calls.at(-1).gamma=form.get('gamma'); styleSubmits++;
   return r.fulfill({json:{job_id:styleSubmits===1?styleId:'c'.repeat(32)}});
 }
 if(p.startsWith('/api/jobs/')){const id=p.split('/').at(-1),base=`/api/assets/${id}/`;
   if(id!==photoId && !styleReady)return r.fulfill({json:{status:'running',job_id:id,mode:'appearance',source_job_id:photoId,stage:'appearance_optimization'}});
   return r.fulfill({json:{status:'completed',job_id:id,mode:id===photoId?'single_image':'appearance',source_job_id:id===photoId?undefined:photoId,assets:{spz:base+'scene.spz',metadata:base+'metadata.json',appearance_manifest:base+'dual.json',photo_colors:base+'photo.bin',painting_colors:base+'painting.bin'}}})}
 if(p.endsWith('metadata.json'))return r.fulfill({json:metadataFixture()});
 if(p.endsWith('dual.json'))return r.fulfill({json:{schema:'shared-gaussian-appearance-v1',colors:{format:'RGBA8',stride_bytes:4,point_order:'decoded base SPZ index',extra_srgb_transform:false,photo:'photo.bin',painting:'painting.bin'},base_geometry:'scene.spz',geometry_verified_equal:['positions','scales','rotations','alphas','count','order'],interaction:{default_radius:.3},gaussian_count:120,sh_degree:0,files:Object.fromEntries(Object.entries(names).map(([n,b])=>[n,{bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')}]))}});
 const bytes=names[p.split('/').at(-1)];if(bytes)return r.fulfill({body:bytes});throw Error(p);
 });
 await page.goto('/');
 await page.locator('#image-input').setInputFiles({name:'painting.png',mimeType:'image/png',buffer:Buffer.from('fixture')});
 await page.locator('#style-gamma').fill('0.5');
 expect(calls.filter(c=>c.method==='POST')).toHaveLength(0);
 await page.locator('#generate').click();
 await expect(page.locator('#realistic-preview')).toBeVisible();
 await expect.poll(()=>page.locator('#realistic-image').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
 await expect(page.locator('#style-painting, #apply-style')).toHaveCount(0);
 releaseGenerate();
 await expect(page.locator('#realistic-branch')).toHaveAttribute('data-status','completed');
 await expect(page.locator('#lateral-demo')).toBeEnabled();
 await page.locator('canvas').scrollIntoViewIfNeeded();
 const photoBox=await page.locator('canvas').boundingBox();
 await page.mouse.move(photoBox.x+photoBox.width/2,photoBox.y+photoBox.height/2);await page.mouse.down();
 await page.mouse.move(photoBox.x+photoBox.width/2+45,photoBox.y+photoBox.height/2+10,{steps:6});await page.mouse.up();
 const previewPosition=await page.evaluate(()=>__appearanceTest.viewer.getViewState().position);
 styleReady=true;
 await expect(page.locator('#style-state')).toContainText('已完成',{timeout:20000});
 const stylePosition=await page.evaluate(()=>__appearanceTest.viewer.getViewState().position);
 stylePosition.forEach((v,i)=>expect(v).toBeCloseTo(previewPosition[i],8));
 await page.locator('#reset-camera').click();
 await page.locator('#crossing-enabled').check();
 await page.locator('canvas').scrollIntoViewIfNeeded();
 const box=await page.locator('canvas').boundingBox();
 const projection=await page.evaluate(()=>__appearanceTest.viewer.getViewState().projection);
 await page.mouse.click(box.x+box.width*(1-.66/2*projection[0])/2,box.y+box.height*(1+.54/2*projection[5])/2);
 await expect.poll(()=>page.evaluate(()=>__appearanceTest.viewer.getCrossingRegions().length)).toBe(1);
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down();
 await page.mouse.move(box.x+box.width/2+65,box.y+box.height/2+15,{steps:8});await page.mouse.up();
 expect(calls.filter(c=>c.path.endsWith('/stylize')).map(c=>c.gamma)).toEqual(['0.5']);
 expect(calls.filter(c=>c.path==='/api/realistic')).toHaveLength(1);
 expect(calls.filter(c=>c.path==='/api/generate')).toHaveLength(1);
 expect(calls.filter(c=>c.path==='/api/preprocess')).toHaveLength(0);
 await expect(page.locator('#realistic-preview')).toBeVisible();
 const before=calls.length;await page.reload();
 await expect(page.locator('#lateral-demo')).toBeEnabled();
 expect(calls.slice(before).every(c=>c.method==='GET')).toBe(true);
 await page.locator('#image-input').setInputFiles({name:'next.png',mimeType:'image/png',buffer:png});
 await expect(page.locator('#realistic-preview')).toBeHidden();
 await expect(page.locator('#realistic-image')).not.toHaveAttribute('src');

});
