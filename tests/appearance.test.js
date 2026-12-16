import test from 'node:test';import assert from 'node:assert/strict';
import{submitStyle}from'../src/api.js';import{validateManifest}from'../src/appearance.js';
test('style uses original source and only painting/gamma, never retries POST',async()=>{
 const old=fetch;let calls=0;globalThis.fetch=async(path,o)=>{calls++;assert.equal(path,'/api/jobs/'+ 'a'.repeat(32)+'/stylize');assert.deepEqual([...o.body.keys()],['painting','gamma']);assert.equal(o.body.get('gamma'),'0.75');return new Response('',{status:429})};
 try{await assert.rejects(submitStyle('a'.repeat(32),new File(['x'],'painting.png'),.75));assert.equal(calls,1)}finally{globalThis.fetch=old}
});
test('manifest rejects external paths, bad schema and mismatched length/count',()=>{
 const id='a'.repeat(32), assets={spz:`/api/assets/${id}/scene.spz`,photo_colors:`/api/assets/${id}/photo.bin`,painting_colors:`/api/assets/${id}/painting.bin`};
 const m={schema:'shared-gaussian-appearance-v1',colors:{format:'RGBA8',stride_bytes:4,point_order:'decoded base SPZ index',extra_srgb_transform:false,photo:'photo.bin',painting:'painting.bin'},base_geometry:'scene.spz',geometry_verified_equal:['positions','scales','rotations','alphas','count','order'],interaction:{default_radius:.3},gaussian_count:2,sh_degree:0,files:Object.fromEntries(['scene.spz','photo.bin','painting.bin'].map(n=>[n,{bytes:8,sha256:'a'.repeat(64)}]))};
 assert.equal(Object.keys(validateManifest(m,id,assets)).length,3);
 assert.throws(()=>validateManifest({...m,sh_degree:1},id,assets));
 assert.throws(()=>validateManifest(m,id,{...assets,photo_colors:'https://evil.test/colors'}));
 m.files['painting.bin'].bytes=7;assert.throws(()=>validateManifest(m,id,assets));
});
import {downloadAppearance} from '../src/appearance.js';
import {createHash} from 'node:crypto';
test('same base hash reuses geometry and photo bytes and only downloads new painting colors',async()=>{
 const id='a'.repeat(32), next='b'.repeat(32), bytes=new Uint8Array(8), hash=createHash('sha256').update(bytes).digest('hex');
 const manifest={schema:'shared-gaussian-appearance-v1',gaussian_count:2,sh_degree:0,base_geometry:'scene.spz',colors:{format:'RGBA8',stride_bytes:4,point_order:'decoded base SPZ index',extra_srgb_transform:false,photo:'photo.bin',painting:'painting.bin'},geometry_verified_equal:['positions','scales','rotations','alphas','count','order'],interaction:{default_radius:1},files:Object.fromEntries(['scene.spz','photo.bin','painting.bin'].map(n=>[n,{bytes:8,sha256:hash}]))};
 const assets=i=>Object.fromEntries([['appearance_manifest','dual.json'],['spz','scene.spz'],['photo_colors','photo.bin'],['painting_colors','painting.bin']].map(([k,f])=>[k,`/api/assets/${i}/${f}`]));
 const old=fetch,calls=[];globalThis.fetch=async p=>{calls.push(p);return p.endsWith('.json')?Response.json(manifest):new Response(bytes)};
 try {const a=await downloadAppearance(id,assets(id));calls.length=0;const b=await downloadAppearance(next,assets(next),undefined,a);assert.equal(a.scene,b.scene);assert.equal(a.photo,b.photo);assert.deepEqual(calls,[`/api/assets/${next}/dual.json`,`/api/assets/${next}/painting.bin`]);}finally{globalThis.fetch=old}
});
