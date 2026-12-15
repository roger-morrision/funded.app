// Staged for the disposable controlled bank after the private bucket, primary
// factory and pairedLaunchPolicy fixture hook land. Never a network launch test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair,PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync} from '@solana/spl-token';
import {bondingCurvePda} from '@pump-fun/pump-sdk';
import {CONFIGURED_DEVNET_PROGRAM} from '../../configured-devnet-program.js';
import {deriveAgencyConfigV3,buildAgencyMintV3InitializeInstruction} from '../../agency-mint-router-v3.js';
import {launchReserveAddresses} from '../../launch-community-reserve.js';
import {createCustodyPairedLaunchQuoteProducer} from '../../server/custody-paired-launch-quote.mjs';
import {devnetCustodyFixture} from '../helpers/devnet-isolation-fixture.mjs';
import {pairedLaunchFixture,setTable,point} from '../helpers/paired-launch-wire-fixture.mjs';
import {launchPreparationRequest} from '../helpers/devnet-generation-launch-event.mjs';

// Same deterministic public identities as the existing synthetic generation fixture.
const publicPoint=i=>Keypair.fromSeed(new Uint8Array(32).fill(i)).publicKey;
async function nativeFixture(t){
 const synthetic=await pairedLaunchFixture({globalBytes:null});
 const {capture,staticAddresses}=synthetic,{deployment:d,terms:p,native:n}=capture;
 const programId=new PublicKey(CONFIGURED_DEVNET_PROGRAM.programId),authority=publicPoint(12),mint=publicPoint(22),payer=publicPoint(31);
 const router=buildAgencyMintV3InitializeInstruction({programId,mint,creator:payer,authority,shares:p,
  selectedAgents:d.agency.selectedAgents,configRevision:d.agency.revision});
 const {vault,destination}=launchReserveAddresses({mint,payer,programId,authority});
 // The disposable operator table is pre-warmed and includes this launch's
 // derived addresses. This is deliberately not a provisioning mechanism.
 setTable(capture,[...new Set([...staticAddresses,...router.instruction.keys.map(k=>String(k.pubkey)),
  ...[bondingCurvePda(mint),vault,destination,publicPoint(5)].map(String)])].filter(k=>k!==String(payer)&&k!==String(mint)));
 const {metadataOrigin,lookupTable,lookupTableHash,lookupAuthority}=d;
 const {quoteMint,tokenProgram,decimals,feeRecipient,buybackFeeRecipient}=p;
 const pairedLaunchPolicy={metadataOrigin,lookupTable,lookupTableHash,lookupAuthority,quoteMint,tokenProgram,decimals,
  feeRecipient,buybackFeeRecipient,pricingMode:'exact-sdk-price-v1',maximumQuoteUnits:'9999999999',maxObservationAgeMs:60000};
 const f=await devnetCustodyFixture(t,{launchServicePolicy:true,standardAgency:d.agency,pairedLaunchPolicy});
 const original=await launchPreparationRequest(f),prepared=await f.generation.prepareLaunch(original.request);
 assert.equal(String(mint),prepared.mint);assert.equal(String(payer),original.record.creatorWallet);
 await f.writerStore.writeMetadata({...original.record,metadataOrigin},null,null);
 for(const name of ['global','fees','quoteControl','mint','walletQuote','agency','lookupTable']){
  const a=n[name],data=Buffer.from(a.dataBase64,'base64');
  let address=a.address,owner=new PublicKey(a.owner);
  if(name==='agency'){
   const config=deriveAgencyConfigV3(programId);address=String(config.address);owner=programId;data[76]=config.bump;
  }
  if(name==='walletQuote'){
   address=String(getAssociatedTokenAddressSync(new PublicKey(quoteMint),payer,false,new PublicKey(tokenProgram)));
   payer.toBuffer().copy(data,32);
  }
  f.accounts.set(address,{owner,executable:false,data,lamports:3000000});
 }
 const context={slot:f.clock.slot+1};
 Object.assign(f.connection,{
  getBlockTime:async()=>Math.floor(Date.now()/1000),getBlockHeight:async()=>200,
  getLatestBlockhashAndContext:async()=>({context,value:{blockhash:String(point('blockhash')),lastValidBlockHeight:325}}),
  isBlockhashValid:async()=>({context,value:true})
 });
 const open=()=>{
  const issuer=createCustodyPairedLaunchQuoteProducer({custodyResident:f.custodyOwner});
  t.after(async()=>{issuer.stop();await issuer.drain();});return issuer;
 };
 const input={mint:String(mint),payer:String(payer),quoteMint,preparationId:prepared.preparationId,
  communityAllocation:3,creatorWalletPercent:40,holderAirdropPercent:40};
 return {...f,open,input,n};
}
test('private paired launch SQL seals one synthetic reserve quote and rejects competing identities without exposing a public row',async t=>{
 const f=await nativeFixture(t),issuer=f.open(),request=f.input;
 const visible=async()=>f.app.query("SELECT entity_key FROM funded_private.app_sealed_state WHERE bucket='launchPairedQuotes'");
 const originals=async()=>f.writer.query("SELECT payload FROM funded_private.sealed_entities WHERE bucket='launchPairedQuotes'");
 assert.equal((await originals()).rowCount,0);
 const [a,b]=await Promise.all([issuer.issue(request),issuer.issue(request)]);
 assert.deepEqual(a,b);assert.equal(a.maximumQuoteUnits,a.quotedQuoteUnits);assert.equal(a.signingAllowed,false);
 const rows=await originals();assert.equal(rows.rowCount,1);assert.equal(rows.rows[0].payload.id,a.quoteId);
 assert.equal((await visible()).rowCount,0);
 issuer.stop();await issuer.drain();
 const restarted=f.open();f.accounts.delete(f.n.global.address);
 assert.deepEqual(await restarted.issue(request),a);
 await assert.rejects(restarted.issue({...request,communityAllocation:4}));
 await assert.rejects(restarted.issue({...request,payer:String(point('other'))}));
 await assert.rejects(restarted.issue({...request,quoteMint:String(point('other'))}));
 assert.deepEqual((await originals()).rows,rows.rows);
 await assert.rejects(f.writerStore.update(state=>{state.launchPairedQuotes={};}));
 assert.deepEqual((await originals()).rows,rows.rows);
});
