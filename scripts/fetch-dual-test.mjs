import{mkdir,writeFile}from'node:fs/promises';
const id=process.argv[2],base='http://127.0.0.1:5175';
// This tool is GET-only and uses the same asset allowlist as the application.
const {validateAssetPath}=await import('../src/api.js');
if(!/^[a-f0-9]{32}$/.test(id))throw Error('id');
const root='.local-test-assets/dual-real/';await mkdir(root,{recursive:true});
const jobResponse=await fetch(base+'/api/jobs/'+id,{redirect:'error'});
if(!jobResponse.ok)throw Error(`Job GET failed (${jobResponse.status})`);
const j=await jobResponse.json();
for(const key of ['appearance_manifest','metadata','spz','painting_spz','photo_colors','painting_colors']){
 const start=performance.now(),r=await fetch(base+validateAssetPath(id,j.assets[key]),{redirect:'error'});if(!r.ok)throw Error(String(r.status));const b=new Uint8Array(await r.arrayBuffer());await writeFile(root+key,b);console.log(JSON.stringify({key,bytes:b.length,ms:performance.now()-start}));
}
