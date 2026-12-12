import test from 'node:test';
import assert from 'node:assert/strict';
const path='/api/tokens/11111111111111111111111111111111/onchain';
test('an older HTTP response cannot overwrite a newer browser stream snapshot',async t=>{
  const original={fetch:globalThis.fetch,location:globalThis.location,installed:globalThis.__richpadLiveCache};
  t.after(()=>{globalThis.fetch=original.fetch;globalThis.location=original.location;globalThis.__richpadLiveCache=original.installed;});
  globalThis.location={href:'http://localhost/',origin:'http://localhost'};globalThis.__richpadLiveCache=false;
  let resolve;globalThis.fetch=()=>new Promise(done=>{resolve=done;});
  const {installLiveCache,rememberLive}=await import('../src/lib/live-cache.js?ordering');
  installLiveCache();
  const pending=fetch('http://localhost'+path);
  rememberLive(path,{slot:20},{freshness:{cluster:'devnet',sourceSlot:20},quiet:true});
  resolve(Response.json({slot:10,freshness:{cluster:'devnet',sourceSlot:10}}));assert.equal((await (await pending).json()).slot,20);
  assert.equal((await (await fetch('http://localhost'+path)).json()).slot,20);
});
