import test from 'node:test';
import assert from 'node:assert/strict';
import {v3PaymentAuthority} from '../server/v3-payment-authority.mjs';
const payer='1'.repeat(32),authority='2'.repeat(32),program='3'.repeat(32);
const fixture=()=>({transaction:{message:{accountKeys:[payer,authority,program],header:{numRequiredSignatures:2},instructions:[{programIdIndex:2,accounts:[1,0]}]}}});
test('wallet fee payer and signed program authority are distinct',()=>assert.equal(v3PaymentAuthority(fixture(),program),authority));
test('versioned compiled instructions can resolve a loaded program but require a static signer authority',()=>{
 const tx=fixture(),message=tx.transaction.message;message.staticAccountKeys=message.accountKeys.slice(0,2);delete message.accountKeys;
 message.compiledInstructions=[{programIdIndex:2,accountKeyIndexes:[1,0]}];delete message.instructions;tx.meta={loadedAddresses:{writable:[],readonly:[program]}};
 assert.equal(v3PaymentAuthority(tx,program),authority);
 message.compiledInstructions[0].accountKeyIndexes[0]=2;assert.equal(v3PaymentAuthority(tx,program),null);
});
test('unsigned and conflicting instruction authorities fail closed',()=>{
 const tx=fixture();tx.transaction.message.header.numRequiredSignatures=1;assert.equal(v3PaymentAuthority(tx,program),null);
 tx.transaction.message.header.numRequiredSignatures=2;tx.transaction.message.instructions.push({programIdIndex:2,accounts:[0]});assert.equal(v3PaymentAuthority(tx,program),null);
});
test('no matching instruction is not evidence of an authority',()=>assert.equal(v3PaymentAuthority(fixture(),'4'.repeat(32)),null));
