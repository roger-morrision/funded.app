import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {checkV3ProductSource} from '../../scripts/check-v3-product-source.mjs';

async function fixture(t,files){
 const root=await mkdtemp(join(tmpdir(),'funded-v3-source-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const [name,value] of Object.entries(files)){
  const target=join(root,name);await mkdir(join(target,'..'),{recursive:true});await writeFile(target,value);
 }
 return root;
}
const policy={retiredPaths:['server/old-router.mjs','scripts/old-upgrade.py'],forbidden:['per-mint-v2','funded-mint-router-v2'],negativeFixtures:{}};

test('V3 product gate rejects reintroduced legacy routes and router identities',async t=>{
 const root=await fixture(t,{'server/current.mjs':"export const scope='per-mint-v2';\n",'server/old-router.mjs':'export const unused=true;\n','scripts/old-upgrade.py':'print("retired target")\n'});
 const result=await checkV3ProductSource(root,policy);
 assert(result.errors.some(value=>value.includes('per-mint-v2')));
 assert(result.errors.some(value=>value.includes('retired product path')));
 assert(result.errors.some(value=>value.includes('scripts/old-upgrade.py')),'Python operator helpers remain in the maintained source gate');
});

test('V3 product gate preserves external SDK APIs and independent current schema versions',async t=>{
 const root=await fixture(t,{'current.mjs':"const sdk='createV2AndBuyInstructions'; const scoring='common-usd-v2'; const api='/tokens/v2/search';\n"});
 assert.deepEqual((await checkV3ProductSource(root,policy)).errors,[]);
});

test('V3 product gate confines negative archived-router fixtures to reviewed test bytes',async t=>{
 const name='contracts/program/src/rotate.rs',source='pub fn rotate() {}\n#[cfg(test)]\nmod tests { const OLD: &str = "funded-mint-router-v2"; }\n';
 const root=await fixture(t,{[name]:source});
 const pinned={...policy,negativeFixtures:{[name]:{sha256:createHash('sha256').update(source).digest('hex'),testMarker:'#[cfg(test)]'}}};
 assert.deepEqual((await checkV3ProductSource(root,pinned)).errors,[]);
 await writeFile(join(root,name),'const OLD: &str = "funded-mint-router-v2";\n'+source);
 assert((await checkV3ProductSource(root,pinned)).errors.length>0);
});

test('V3 product gate rejects retired contract entrypoints without a version label',async t=>{
 const root=await fixture(t,{'contracts/funded-fee-router/programs/funded-fee-router/src/lib.rs':'pub fn settle_mint(ctx: Context<SettleMint>) {}\n'});
 assert((await checkV3ProductSource(root,policy)).errors.some(value=>value.includes('retired contract entrypoint')));
});

test('V3 product gate permits pinned unavailable tombstones but rejects retired endpoint consumers',async t=>{
 const name='server/routes/current.mjs',source="const path='/api/settlements/claims'; respond(res,410,{error:'Unavailable'});\n";
 const root=await fixture(t,{[name]:source,'scripts/consumer.mjs':"fetch('/api/settlements/claims');\n"});
 const pinned={...policy,retiredRequestPaths:['/api/settlements/claims'],unavailableTombstones:{[name]:{sha256:createHash('sha256').update(source).digest('hex'),responseMarker:'respond(res,410,'}}};
 const result=await checkV3ProductSource(root,pinned);
 assert(result.errors.some(value=>value.includes('scripts/consumer.mjs')));
 assert(!result.errors.some(value=>value.includes(name)));
});
