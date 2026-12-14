import test from 'node:test';
import assert from 'node:assert/strict';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {requireDevnetGenerationCustodyResident} from '../../server/devnet-generation-custody.mjs';
import {bindCustodyResidentRole,requireCustodyResidentRole,assertCustodyResidentRoleCurrent} from '../../server/custody-resident-role.mjs';
import {configuredDevnetProgram} from '../../configured-devnet-program.js';
test('actual resident binds only immutable public payout roles and pinned unopened key references',async t=>{
 const refs={FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:'/missing-test-only/authority-key',SOLANA_KEEPER_SECRET_KEY_FILE:'/missing-test-only/keeper-key',SOLANA_REFERRAL_PAYOUT_SECRET_KEY_FILE:'/missing-test-only/referral-key',FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE:'/missing-test-only/community-owner-key'},f=await devnetCustodyFixture(t,{residentReferences:refs}),resident=f.custodyOwner,actual=requireDevnetGenerationCustodyResident(resident),next={policy:f.policy,residentEnv:f.residentEnv},roleRows=[['authority',f.policy.generation.deployment.authority],['keeper',f.policy.generation.deployment.keeper],['referral',f.policy.generation.appTradeFees.referralVault],['community-app-owner',configuredDevnetProgram('devnet',f.policy.generation.deployment.programId).upgradeAuthority]];
 await assert.rejects(bindCustodyResidentRole({resident:f.resident,signerPublicKey:f.policy.generation.deployment.authority}),/actual private isolated/i);

 for(const[role,publicKey]of roleRows){
  const binding=await bindCustodyResidentRole({resident,signerPublicKey:publicKey}),saved=requireCustodyResidentRole(binding,{store:f.writerStore,generation:actual.generation,publicKey,role});assert.equal(saved.financialAdmission,false);assert.equal(saved.env,next.residentEnv);assert.equal(saved.resident,resident);assert.match(saved.keyFile,/^\/missing-test-only\//);await assertCustodyResidentRoleCurrent(binding);
  assert.throws(()=>requireCustodyResidentRole({...binding}));assert.throws(()=>requireCustodyResidentRole(binding,{store:{read:()=>f.writerStore.read()}}));
  const original=next.residentEnv[saved.referenceVariable];next.residentEnv[saved.referenceVariable]='/other-reference';assert.throws(()=>requireCustodyResidentRole(binding),/reference changed/);next.residentEnv[saved.referenceVariable]=original;
  assert.throws(()=>actual.generation.requireSource({operation:'custody-sign',signerPublicKey:publicKey}),/unsupported/);
 }
 await assert.rejects(bindCustodyResidentRole({resident,signerPublicKey:next.policy.generation.appTradeFees.treasury}),/No pinned/);
});
