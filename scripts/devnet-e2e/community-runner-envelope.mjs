import assert from 'node:assert/strict';import bs58 from 'bs58';
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const exact=value=>typeof value==='string'&&/^(0|[1-9]\d*)$/.test(value);
function signedWire(signature,encoded){
 assert(typeof signature==='string'&&bs58.decode(signature).length===64,'Canonical original signature required.');
 assert(typeof encoded==='string');const bytes=Buffer.from(encoded,'base64');
 assert(bytes.length>=65&&bytes.length<=1232&&bytes.toString('base64')===encoded&&bytes[0]===1&&bs58.encode(bytes.subarray(1,65))===signature,'Original signed wire identity is invalid.');return bytes;
}
export function validateCommunityRunState(state){
 assert(plain(state)&&state.version===1&&typeof state.mint==='string'&&typeof state.revision==='string'&&/^[a-f0-9]{40}$/.test(state.revision),'Invalid runner journal envelope.');
 assert(plain(state.wires)&&plain(state.completed),'Runner wire and completion maps must be plain objects.');
 for(const [signature,row] of Object.entries(state.wires)){
  assert(plain(row)&&row.signature===signature&&typeof row.attempted==='boolean','Malformed keyed original runner wire.');signedWire(signature,row.transactionBase64);
  assert(typeof row.label==='string'&&/^(fund|migrate-capture|buy:trade|buy:setup:[a-f0-9]{64})$/.test(row.label));
  assert(typeof row.blockhash==='string'&&bs58.decode(row.blockhash).length===32);
  for(const name of ['maximumDebitLamports','payerDebitLamports'])if(Object.hasOwn(row,name))assert(exact(row[name]));
  for(const name of ['finalizedSlot','lastValidBlockHeight'])if(Object.hasOwn(row,name))assert(Number.isSafeInteger(row[name])&&row[name]>0);
 }
 for(const [name,value] of Object.entries(state.completed))assert(name==='capture'?value===true:['fund','buy','migration'].includes(name)&&typeof value==='string'&&bs58.decode(value).length===64);
 assert.deepEqual(state,JSON.parse(JSON.stringify(state)),'Runner state contains values that JSON cannot persist exactly.');return state;
}
export function validateCommunitySetupStorage(mapping){
 assert(plain(mapping),'Setup recovery storage must be a plain object.');for(const value of Object.values(mapping)){
  assert(typeof value==='string');const row=JSON.parse(value);assert(plain(row),'Malformed keyed setup recovery row.');signedWire(row.signature,row.transactionBase64);
 }return mapping;
}
export async function assertCommunityWireOnDisk({state,signature,wire,readState,requireAttempted=true}){
 validateCommunityRunState(state);const disk=validateCommunityRunState(await readState());
 assert.equal(disk.mint,state.mint);assert.equal(disk.revision,state.revision);
 const memory=state.wires[signature],saved=disk.wires[signature];assert(plain(memory)&&plain(saved),'Original wire was not persisted.');
 assert.deepEqual(saved,memory,'Current disk journal differs from the original in memory.');assert.equal(saved.transactionBase64,Buffer.from(wire).toString('base64'));
 if(requireAttempted)assert.equal(saved.attempted,true,'Submission intent must be durable before transport.');return saved;
}
export async function persistCommunityRunWire({state,attempt,label,save,readState}){
 validateCommunityRunState(state);const old=Object.values(state.wires).find(row=>row.label===label);
 assert(!old||old.signature===attempt.signature,'Original action signature already exists; reconcile it first.');
 const row={...attempt,label,attempted:old?.attempted||false};signedWire(row.signature,row.transactionBase64);state.wires[row.signature]=row;
 validateCommunityRunState(state);await save();await assertCommunityWireOnDisk({state,signature:row.signature,wire:Buffer.from(row.transactionBase64,'base64'),readState,requireAttempted:false});return row;
}
