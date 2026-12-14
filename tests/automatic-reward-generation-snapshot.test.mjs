import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,link,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createAutomaticRewardFileRepository,inspectAutomaticRewardGenerationSync,inspectAutomaticRewardStoreIdentity} from '../server/automatic-reward-file-repository.mjs';

test('synchronous generation snapshot reads the uncached actual repository and rejects copied stores and linked files',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'reward-generation-snapshot-'));t.after(()=>rm(directory,{recursive:true,force:true}));const path=join(directory,'rewards.json'),store=createAutomaticRewardFileRepository(path),marker={version:1,generation:{generationId:'qa'},generationIdentityDigest:'a'.repeat(64)};
 await writeFile(path,JSON.stringify({version:2,devnetGeneration:marker,other:'never projected'}));const snapshot=inspectAutomaticRewardGenerationSync(store);assert.equal(snapshot.namespace,(await inspectAutomaticRewardStoreIdentity(store)).namespace);assert.deepEqual(snapshot.devnetGeneration,marker);assert.equal(snapshot.other,undefined);
 snapshot.devnetGeneration.generation.generationId='copied';assert.deepEqual(inspectAutomaticRewardGenerationSync(store).devnetGeneration,marker);
 for(const fake of [{...store},{path},()=>true])assert.throws(()=>inspectAutomaticRewardGenerationSync(fake),/actual FILE/i);
 await writeFile(path,JSON.stringify({version:2}));assert.equal(inspectAutomaticRewardGenerationSync(store).devnetGeneration,undefined);
 await writeFile(path,JSON.stringify({version:9,devnetGeneration:marker}));assert.throws(()=>inspectAutomaticRewardGenerationSync(store),/version/i);
 await writeFile(path,JSON.stringify({version:2,devnetGeneration:marker}));const linked=join(directory,'alias.json');await link(path,linked);assert.throws(()=>inspectAutomaticRewardGenerationSync(store),/single-link/i);await unlink(linked);assert.deepEqual(inspectAutomaticRewardGenerationSync(store).devnetGeneration,marker);
});
