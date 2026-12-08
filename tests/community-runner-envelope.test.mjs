import test from 'node:test';import assert from 'node:assert/strict';import bs58 from 'bs58';
import {persistCommunityRunWire,validateCommunityRunState,assertCommunityWireOnDisk} from '../scripts/devnet-e2e/community-runner-envelope.mjs';
const signature=bs58.encode(Buffer.alloc(64)),wire=Buffer.concat([Buffer.from([1]),Buffer.alloc(64),Buffer.from([0])]);
const fixture=()=>({version:1,mint:'11111111111111111111111111111111',revision:'a'.repeat(40),wires:{},completed:{}});
test('actual funding and migration JSON persistence rejects malformed maps and keyed rows before an inert transport can run',async()=>{
 for(const label of ['fund','migrate-capture'])for(const invalid of [null,false,0,'',[]])for(const target of ['wires','completed','wireRow']){
  const state=fixture();if(target==='wireRow')state.wires[signature]=invalid;else state[target]=invalid;let disk,sends=0;
  const save=async()=>{disk=JSON.parse(JSON.stringify(state));},readState=async()=>disk;
  await assert.rejects((async()=>{await persistCommunityRunWire({state,attempt:{signature,transactionBase64:wire.toString('base64'),blockhash:'11111111111111111111111111111111'},label,save,readState});
   await assertCommunityWireOnDisk({state,signature,wire,readState});sends++;})());assert.equal(sends,0);
 }
});
test('funding and migration send guard rereads the durable JSON and refuses dropped or changed wire bytes',async()=>{
 for(const label of ['fund','migrate-capture']){
  const state=fixture();let disk;
  const save=async()=>{disk=JSON.parse(JSON.stringify(state));},readState=async()=>disk;
  await persistCommunityRunWire({state,attempt:{signature,transactionBase64:wire.toString('base64'),blockhash:'11111111111111111111111111111111'},label,save,readState});
  state.wires[signature].attempted=true;await save();
  await assertCommunityWireOnDisk({state,signature,wire,readState});
  disk.wires={};await assert.rejects(assertCommunityWireOnDisk({state,signature,wire,readState}));
  await save();disk.wires[signature].transactionBase64=Buffer.alloc(70).toString('base64');await assert.rejects(assertCommunityWireOnDisk({state,signature,wire,readState}));
 }
});
test('truthy arrays and values that JSON would discard cannot form a durable runner envelope',()=>{
 const state=fixture();assert.doesNotThrow(()=>validateCommunityRunState(state));
 for(const invalid of [[],null,false,0,'']){const copy=fixture();copy.completed=invalid;assert.throws(()=>validateCommunityRunState(copy));}
 const hidden=fixture();hidden.wires[signature]=undefined;assert.throws(()=>validateCommunityRunState(hidden));
});
