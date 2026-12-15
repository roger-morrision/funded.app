// Deterministic isolated QA key; mounted readonly before effective config pin.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtemp,mkdir,writeFile,chmod,rm} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Keypair,PublicKey} from '@solana/web3.js';
import {createHash} from 'node:crypto';
import bs58 from 'bs58';
import {custodyStandardAgencySetup} from './custody-launch-agency-event.mjs';
import {custodyLaunchSetupFixture} from './custody-launch-setup-fixture.mjs';
import {createCustodyReservationJournal} from '../../server/custody-reservation-journal.mjs';
import {verifyCustodyNativeQuote,custodyHash,decodeCustodyWire} from '../../server/custody-native-costs.mjs';
export async function custodySourcePhysicalFixture(t,options={}){
 assert(options&&Object.getPrototypeOf(options)===Object.prototype&&Reflect.ownKeys(options).every(name=>['residentFinancialReferences','selectedAppReferences','walletIdentityReferences','agency','autoSettlement','developerEscrow','releasedBeforeSetup','community'].includes(name)),'Exact physical fixture reference options required.');for(const d of Object.values(Object.getOwnPropertyDescriptors(options)))assert(d.enumerable&&Object.hasOwn(d,'value'),'Physical fixture references require data values.');
 if(Object.hasOwn(options,'community'))assert(options.agency===true&&typeof options.community==='boolean');
 if(Object.hasOwn(options,'releasedBeforeSetup'))assert(options.agency===true&&options.developerEscrow===true&&typeof options.releasedBeforeSetup==='boolean');
 const {residentFinancialReferences={},selectedAppReferences={},walletIdentityReferences={}}=options;
 const {key,keyFile}=await mountLaunchFixtureAuthority(t,options.autoSettlement);
 return makePhysical(t,{key,keyFile,residentFinancialReferences,selectedAppReferences,walletIdentityReferences,options});
}
export async function mountLaunchFixtureAuthority(t,withKeeper=false){
 const directory=await mkdtemp(join(tmpdir(),'custody-source-key-')),mount='/run/funded-custody-source-qa',key=Keypair.fromSeed(new Uint8Array(32).fill(12)),keyFile=mount+'/authority.json';let mounted=false;
 t.after(async()=>{if(mounted)execFileSync('umount',[mount]);assert(directory.startsWith('/tmp/custody-source-key-'));await rm(directory,{recursive:true,force:true});});
 if(withKeeper)await writeFile(join(directory,'keeper.json'),JSON.stringify(Array.from(Keypair.fromSeed(new Uint8Array(32).fill(13)).secretKey)),{mode:0o400});
 await chmod(directory,0o755);await writeFile(join(directory,'authority.json'),JSON.stringify(Array.from(key.secretKey)),{mode:0o400});await mkdir(mount,{recursive:true});execFileSync('mount',['--bind',directory,mount]);mounted=true;execFileSync('mount',['-o','remount,bind,ro',mount]);
 return {key,keyFile};
}
async function makePhysical(t,{key,keyFile,residentFinancialReferences,selectedAppReferences,walletIdentityReferences,options}){
 const f=await (options.agency?custodyStandardAgencySetup:custodyLaunchSetupFixture)(t,{residentReferences:{FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY_FILE:keyFile,...(options.autoSettlement?{SOLANA_KEEPER_SECRET_KEY_FILE:'/run/funded-custody-source-qa/keeper.json'}:{})},residentFinancialReferences,selectedAppReferences,walletIdentityReferences,community:options.community,developerEscrow:options.developerEscrow,releasedBeforeSetup:options.releasedBeforeSetup,...(options.autoSettlement?{autoSettlement:true}:{})}),journal=createCustodyReservationJournal({store:f.store,generation:f.generation});
 t.after(async()=>{journal.stop();await journal.drain();});let opens=0;const open=fs.openSync;t.mock.method(fs,'openSync',function(...args){if(args[0]===keyFile)opens++;return open.apply(this,args);});syncBuiltinESMExports();t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
 const quote=await verifyCustodyNativeQuote({store:f.store,generation:f.generation,request:f.request});assert(quote);const saved=await journal.reserve({request:f.request,quote}),scope={genesisHash:f.request.genesisHash,authority:f.request.authority,reservationId:saved.row.reservationId},sourceRequest={source:{kind:'protected-v3-launch-setup',mint:f.request.sources[0].mint},operation:'custody-sign',family:'reward',intentId:f.request.intentId,intentHash:f.request.intentHash,phase:'vault',messageHash:saved.row.messageHash,reservationId:saved.row.reservationId,quoteHash:custodyHash(saved.row.quote),signerPublicKey:f.request.authority};
 const native={balance:4000000000};f.connection.getBalanceAndContext=async()=>({context:{slot:f.clock.slot+1},value:native.balance});
 const landVault=transactionBase64=>{
  const wire=decodeCustodyWire(transactionBase64),program=new PublicKey(f.request.adapter.input.programId),mint=new PublicKey(f.request.adapter.input.mint),[vault,bump]=PublicKey.findProgramAddressSync([Buffer.from('reward-vault-v1'),key.publicKey.toBuffer(),mint.toBuffer()],program),names=(wire.transaction.message.staticAccountKeys||wire.transaction.message.accountKeys).map(String),balance=address=>String(address)===String(key.publicKey)?native.balance:f.accounts.get(String(address))?.lamports||0;
  assert(!f.accounts.has(String(vault)));const pre=names.map(balance),data=Buffer.alloc(73);createHash('sha256').update('account:RewardVault').digest().subarray(0,8).copy(data);key.publicKey.toBuffer().copy(data,8);mint.toBuffer().copy(data,40);data[72]=bump;native.balance-=6000;f.accounts.set(String(vault),{owner:program,executable:false,data,lamports:1000});
  const signature=bs58.encode(wire.transaction.signatures[0]),slot=f.clock.slot+10,tx={slot,blockTime:1800000001,transaction:{message:wire.transaction.message,signatures:[signature]},meta:{err:null,fee:5000,preBalances:pre,postBalances:names.map(balance),loadedAddresses:{writable:[],readonly:[]},preTokenBalances:[],postTokenBalances:[]}};f.transactions.set(signature,tx);f.clock.slot=slot+100;return{signature,tx};
 };
 return{...f,journal,saved,scope,sourceRequest,keyFile,key,native,landVault,get keyOpens(){return opens;}};
}
