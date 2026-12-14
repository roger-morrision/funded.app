import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey,Transaction,TransactionInstruction,SystemProgram} from '@solana/web3.js';
import bs58 from 'bs58';
import {PUMP_PROGRAM_ID} from '@pump-fun/pump-sdk';
import nacl from 'tweetnacl';
import {metadataStatement} from '../../devnet-metadata.js';
import {parseSignedMetadata} from '../../server/devnet-metadata.mjs';
import {metadataStatementHash,launchIntentHash} from '../../atomic-launch-authorization.js';
import {buildAtomicLaunchInstruction} from '../../atomic-launch.js';
import {buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {MARKETING_AGENCY_POLICY,newLaunchAgencySelection} from '../../config/marketing-agency.js';
import {APPROVED_PROTOCOL_FEE_SPLIT} from '../../distribution-policy.js';
import {verifyAtomicLaunchAuthorization,launchReceiptInstructions} from '../../server/atomic-launch-receipt.mjs';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {verifyLaunchServiceFee} from '../../server/launch-service-fee-proof.mjs';
import {verifyAtomicLaunchReserveTransfer} from '../../server/community-reserve-status.mjs';
import {launchServiceMemo} from '../../launch-service-fee.js';
import {createTransferCheckedInstruction,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {SOLANA_GENESIS} from '../../solana-network.js';

test('mint preparation signatures require explicit Devnet capability and cannot impersonate creator',async()=>{
  const mint=Keypair.generate(),creator=Keypair.generate();
  const record={mint:String(mint.publicKey),creatorWallet:String(creator.publicKey),name:'Atomic',symbol:'ATOM',description:'',tagline:'',roadmap:'',website:'',x:'',telegram:'',discord:'',imageSha256:''};
  const input={...record,authorization:{kind:'mint-launch-v1',signature:Buffer.from(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),mint.secretKey)).toString('base64')}};
  assert.throws(()=>parseSignedMetadata(input),/signature|capability/i);
  const parsed=parseSignedMetadata(input,{cluster:'devnet',atomicLaunchEnabled:true});
  assert.equal(parsed.record.metadataAuthorization.kind,'mint-launch-v1');
  assert.match(await metadataStatementHash(parsed.record),/^[a-f0-9]{64}$/);
  assert.equal(await metadataStatementHash(parsed.record),await metadataStatementHash(record));
  assert.throws(()=>parseSignedMetadata({...input,name:'Tampered'},{atomicLaunchEnabled:true}),/signature/i);
  assert.throws(()=>parseSignedMetadata({...input,cluster:'mainnet-beta'},{cluster:'mainnet-beta',atomicLaunchEnabled:true}),/capability|Devnet/i);
  const legacy={...record,signature:bs58.encode(nacl.sign.detached(new TextEncoder().encode(metadataStatement(record)),creator.secretKey))};
  assert.deepEqual(parseSignedMetadata(legacy).record,record);
});

async function fixture(extra=()=>[]){
  const mint=Keypair.generate().publicKey,creator=Keypair.generate().publicKey,authority=Keypair.generate().publicKey;
  const programId=CONFIGURED_DEVNET_PROGRAM.programId,shares={creatorWalletPercent:50,holderAirdropPercent:20,solClaimPercent:10};
  const agency={version:MARKETING_AGENCY_POLICY.version,configRevision:'4',selectedAgents:newLaunchAgencySelection()};
  const init=buildAgencyMintV3InitializeInstruction({programId,mint,creator,authority,shares,selectedAgents:agency.selectedAgents,configRevision:'4'}).instruction;
  const metadata={mint:String(mint),creatorWallet:String(creator),name:'Atomic',symbol:'ATOM'};
  const policy={...metadata,cluster:'devnet',signature:'launch-signature',communityAllocation:3,developerLockSeconds:300,xUserId:'12345',
    feeDistribution:{creatorDirected:{shares,recipients:{xAccount:'@fixture'}}},marketingAgency:agency,
    pumpFeeRoute:{scope:'per-mint-v3',router:String(init.keys[5].pubkey),programId,initialAuthority:String(authority),protocolSplit:APPROVED_PROTOCOL_FEE_SPLIT}};
  const metadataHash=await metadataStatementHash(metadata),intentHash=await launchIntentHash(policy,metadataHash);
  const authorization={kind:'atomic-launch-v1',version:1,intentHash,metadataStatementHash:metadataHash};
  const create=new TransactionInstruction({programId:PUMP_PROGRAM_ID,keys:[{pubkey:mint,isSigner:true,isWritable:true},{pubkey:creator,isSigner:true,isWritable:true}],data:Buffer.from('d6904cec5f8b31b4','hex')});
  const transfer=SystemProgram.transfer({fromPubkey:creator,toPubkey:authority,lamports:100});
  const wrapper=buildAtomicLaunchInstruction({initializeInstruction:init,instructions:[create,transfer,...extra({mint,creator,authority})],intentHash});
  const tx=new Transaction({feePayer:creator,recentBlockhash:String(Keypair.generate().publicKey)}).add(wrapper);
  const transaction={transaction:{message:tx.compileMessage(),signatures:['launch-signature']},meta:{err:null}};
  return {transaction,signature:'launch-signature',policy,metadata,authorization,programId,cluster:'devnet',enabled:true};
}
test('atomic receipt commits all policy terms and preserves transaction-independent hashing',async()=>{
  const f=await fixture();
  assert.deepEqual(await verifyAtomicLaunchAuthorization(f),f.authorization);
  assert.equal(await launchIntentHash({...f.policy,signature:'later-signature'},f.authorization.metadataStatementHash),f.authorization.intentHash);
  assert.equal(launchReceiptInstructions(f.transaction).length,3);
  for(const policy of [{...f.policy,communityAllocation:4},{...f.policy,developerLockSeconds:21600},{...f.policy,xUserId:'99999'}, {...f.policy,cluster:'mainnet-beta'},
    {...f.policy,mint:String(Keypair.generate().publicKey)},{...f.policy,creatorWallet:String(Keypair.generate().publicKey)},
    {...f.policy,marketingAgency:{...f.policy.marketingAgency,configRevision:'5'}},
    {...f.policy,launchServiceFee:{quoteId:'changed',policyHash:'a'.repeat(64),amountLamports:'1',recipient:f.policy.creatorWallet}}])
    await assert.rejects(verifyAtomicLaunchAuthorization({...f,policy}));
  await assert.rejects(verifyAtomicLaunchAuthorization({...f,metadata:{...f.metadata,name:'Changed'}}));
  await assert.rejects(verifyAtomicLaunchAuthorization({...f,programId:String(Keypair.generate().publicKey)}));
  await assert.rejects(verifyAtomicLaunchAuthorization({...f,enabled:false}));
  await assert.rejects(verifyAtomicLaunchAuthorization({...f,authorization:null}));
  const tx=structuredClone(f.transaction);tx.meta.err={InstructionError:[0,'Failed']};
  await assert.rejects(verifyAtomicLaunchAuthorization({...f,transaction:tx}));
  const header=f.transaction.transaction.message.header;header.numRequiredSignatures=1;
  await assert.rejects(verifyAtomicLaunchAuthorization(f),/signers/);
});

test('wrapped fee and reserve proofs retain exact treasury and token delta checks',async()=>{
  const source=Keypair.generate().publicKey,destination=Keypair.generate().publicKey;
  const quoteId='launch_service_1_'+'a'.repeat(16);
  const f=await fixture(({mint,creator})=>[
    new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),keys:[],data:Buffer.from(launchServiceMemo(String(mint),quoteId))}),
    createTransferCheckedInstruction(source,mint,destination,creator,123n,6,[],TOKEN_2022_PROGRAM_ID),
  ]);
  const tx=f.transaction,keys=tx.transaction.message.accountKeys.map(String),treasury=f.policy.pumpFeeRoute.initialAuthority;
  tx.slot=10;tx.blockTime=Math.floor(Date.now()/1000);tx.meta.preBalances=keys.map(()=>1000);tx.meta.postBalances=keys.map(()=>1000);
  tx.meta.postBalances[keys.indexOf(treasury)]+=100;
  tx.meta.postTokenBalances=[{accountIndex:keys.indexOf(String(destination)),mint:f.policy.mint,uiTokenAmount:{amount:'123'}}];
  const quote={id:quoteId,cluster:'devnet',genesisHash:SOLANA_GENESIS.devnet,payer:f.policy.creatorWallet,recipient:treasury,amountLamports:'100',policyHash:'a'.repeat(64),createdAt:new Date(Date.now()-10000).toISOString(),expiresAt:new Date(Date.now()+10000).toISOString()};
  const fee={transaction:tx,signature:f.signature,mint:f.policy.mint,payer:f.policy.creatorWallet,quote};
  assert.equal(verifyLaunchServiceFee(fee).balanceDeltaVerified,true);
  const reserve={transaction:tx,mint:f.policy.mint,creator:f.policy.creatorWallet,source,destination,required:123n,decimals:6};
  assert.equal(verifyAtomicLaunchReserveTransfer(reserve),true);
  tx.meta.postBalances[keys.indexOf(treasury)]--;
  assert.throws(()=>verifyLaunchServiceFee(fee),/delta/);
  tx.meta.postTokenBalances[0].uiTokenAmount.amount='124';
  assert.equal(verifyAtomicLaunchReserveTransfer(reserve),false);
});
