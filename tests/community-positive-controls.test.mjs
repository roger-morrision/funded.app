import test from 'node:test';
import assert from 'node:assert/strict';
import {graduationBudget,migrationBudget,deliveryBudget} from '../scripts/devnet-e2e/community-positive-controls.mjs';
test('graduation includes app fee, slippage, setup, migration and fees while protecting the real funder',()=>{
 const input={funderBalance:1587626600,buyMax:368650000,appFee:3650000,setup:3000000,migration:20000000,network:50000};
 assert.equal(graduationBudget(input).fundingLamports,'398000000');
 for(const change of [{funderBalance:1500000000},{buyMax:400000000},{network:-1},{migration:20000001}])assert.throws(()=>graduationBudget({...input,...change}));
});
test('migration requires actual complete curve and positive unsigned simulation, with exact payer cost inside cap',()=>{
 const input={complete:true,poolAbsent:true,simulationError:null,payerBefore:40000000,payerAfter:39100000,fee:5000,wireBytes:1080};
 assert.equal(migrationBudget(input).payerDebitLamports,'900000');
 for(const change of [{complete:false},{poolAbsent:false},{simulationError:{InstructionError:[1,6006]}},{payerAfter:19000000},{payerAfter:40000001},{fee:null},{wireBytes:1233}])assert.throws(()=>migrationBudget({...input,...change}));
});
test('delivery uses actual missing ATAs and variable leaves, includes owner approval separately and demands durable bounded signing',()=>{
 const input={leafCount:28,missingAtas:28,ataRent:772500,paymentRent:566500,openingRent:4944000,approvalRent:1648000,fee:5000,
  authorityBalance:7828319978,authorityPending:0,durableAuthority:true,durableApproval:true,perMintCapEnforced:true,ownerApprovalAuthorized:true};
 const plan=deliveryBudget(input);assert.equal(plan.authorityLamports,'42581000');assert.equal(plan.approvalLamports,'1653000');
 for(const change of [{leafCount:37,missingAtas:37},{missingAtas:29},{durableAuthority:false},{durableApproval:false},{perMintCapEnforced:false},{ownerApprovalAuthorized:false},{authorityBalance:3030000000}])assert.throws(()=>deliveryBudget({...input,...change}));
});
