// Actual private PG/FILE/source identity; native chain records remain synthetic.
// No SourcePermit, native financial admission, signer handle or transport occurs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,VersionedTransaction} from '@solana/web3.js';
import {generationSourceFixture} from '../helpers/devnet-generation-source-fixture.mjs';
import {launchPreparationRequest,addManagedLaunchEvent} from '../helpers/devnet-generation-launch-event.mjs';
import {createPayoutFixture} from '../readiness/reward-payout-fixture-core.mjs';
import {deriveCustodyRewardIntent,buildCustodyRewardTransaction,verifyCustodyRewardQuote} from '../../server/custody-native-reward-adapter.mjs';
test('actual saved X reward policy cannot be removed from caller JSON to obtain ordinary authority cost facts',async t=>{
 const f=await generationSourceFixture(t),launch=await launchPreparationRequest(f);await f.generation.prepareLaunch(launch.request);const event=await addManagedLaunchEvent(f,launch),creation=await f.generation.verifyNativeCreation({mint:launch.record.mint,signature:event.signature,expectedKind:'protected-v3-launch'});
 await f.generation.verifyRegistrationPolicy({creation:creation.creation,record:event.record});await f.store.update(state=>{state.launches[event.record.mint]=event.record;f.generation.bindRegisteredSource(state,{creation:creation.creation,record:event.record,kind:'protected-v3-launch'});});
 const nativeRead=f.connection.getAccountInfo;f.connection.getAccountInfoAndContext=async address=>({context:{slot:f.clock.slot+1},value:await nativeRead(address)});
 const deployment=f.policy.generation.deployment,bank=createPayoutFixture({expected:{programId:new PublicKey(deployment.programId),mint:launch.mint.publicKey,authority:new PublicKey(deployment.authority)},market:{slot:f.clock.slot+1},release:{programDataSha256:deployment.programDataSha256},connection:f.connection});
 bank.rows.get(String(bank.router)).data=Buffer.from(f.accounts.get(String(bank.router)).data);f.connection.getMultipleAccountsInfoAndContext=async keys=>({context:{slot:bank.slot},value:keys.map(k=>bank.rows.get(String(k))||f.accounts.get(String(k))||null)});f.connection.getTransaction=async signature=>f.transactions.get(signature)||null;f.connection.getSignatureStatuses=async signatures=>({context:{slot:bank.slot},value:signatures.map(s=>{const tx=f.transactions.get(s);return tx?{slot:tx.slot,confirmationStatus:'finalized',err:null}:null;})});f.connection.isBlockhashValid=async()=>({context:{slot:bank.slot},value:true});f.connection.getBlockHeight=async()=>1000;
 const source=await f.generation.inspectSource({source:{kind:'protected-v3-launch',mint:launch.record.mint}}),input={cluster:'devnet',programId:deployment.programId,programDataSha256:deployment.programDataSha256,mint:launch.record.mint,blockhash:String(Keypair.fromSeed(new Uint8Array(32).fill(91)).publicKey),lastValidBlockHeight:2000,plan:bank.plan,leaf:bank.leaf};
 const request={version:1,generationId:f.policy.generation.generationId,generationIdentityDigest:f.generation.publicDescriptor().generationIdentityDigest,genesisHash:f.policy.generation.genesisHash,authority:deployment.authority,family:'reward',sources:[{kind:'protected-v3-launch',mint:launch.record.mint,sourceHash:source.sourceHash}],receivingWallets:[bank.leaf.recipient],adapter:{kind:'reward-payout-v1',input}};Object.assign(request,deriveCustodyRewardIntent({request}));
 const before={vault:String(bank.vault),reserve:String(bank.reserve),payment:String(bank.payment(bank.leaf)),originalAuthority:String(bank.original),tokenProgram:null},transaction=buildCustodyRewardTransaction({kind:request.adapter.kind,input,authority:request.authority,before}),raw=transaction.serialize({requireAllSignatures:false,verifySignatures:false}),wire={transaction:VersionedTransaction.deserialize(raw),message:transaction.serializeMessage(),raw,requiredSigners:[deployment.authority],signatures:[]};request.transactionBase64=raw.toString('base64');
 const context={store:f.store,connection:f.connection,generation:f.generation,binding:f.generation.publicDescriptor(),policy:f.policy};
 await f.rewardStore.transaction(state=>{state.schedules[bank.plan.id]={...structuredClone(bank.plan),kind:'x',feePayerMode:'x-recipient-wallet-v1',xClaim:{wallet:bank.leaf.recipient}};});
 await assert.rejects(verifyCustodyRewardQuote({context,request,wire}),/actual|owned|saved|wallet|policy|X reward/i);
 await f.rewardStore.transaction(state=>{state.schedules[bank.plan.id]={...structuredClone(bank.plan),kind:'holder'};});
 const facts=await verifyCustodyRewardQuote({context,request,wire});assert.equal(facts.family,'reward');assert.equal(facts.source.financialAdmission,false);assert.equal(bank.sends,0);
 await f.rewardStore.transaction(state=>{delete state.schedules[bank.plan.id];});await assert.rejects(verifyCustodyRewardQuote({context,request,wire}),/actual|owned|saved|plan/i);
});
