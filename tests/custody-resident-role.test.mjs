import test from 'node:test';
import assert from 'node:assert/strict';
import {bindCustodyResidentRole,requireCustodyResidentRole} from '../server/custody-resident-role.mjs';
test('resident role ownership rejects copied owners public labels and key loaders before private reference reads',async()=>{
 let reads=0;const options={resident:{},signerPublicKey:'caller',get loadKey(){reads++;throw Error('Key loader touched');}};
 await assert.rejects(bindCustodyResidentRole(options));assert.equal(reads,0);
 await assert.rejects(bindCustodyResidentRole({resident:{get generation(){reads++;throw Error('Copied owner touched');}},signerPublicKey:'caller'}));assert.equal(reads,0);
 for(const value of [null,{},Object.freeze({role:'authority',publicKey:'caller',keyFile:'/run/secrets/caller',financialAdmission:true})])assert.throws(()=>requireCustodyResidentRole(value));
});
