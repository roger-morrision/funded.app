// Listing only. One finalized automation batch per explicit inventory page.
// The primary independently proves eligibility, amounts and original lifetime.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deriveMintAutomationV3,verifyMintAutomationV3} from '../mint-automation-v3.js';
import {deriveAgencyPolicyV3} from '../mint-router-v3-token.js';
import {automationRecipients} from './paired-token-claims.mjs';
import {pairedReceiptSource} from './paired-claim-recovery.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pageSize=12;
export function pairedDiscoveryInventory({state,descriptor,deployment,wallet,xUserId}){
 const records=[];
 for(const launch of Object.values(state.launches||{})){
  if(!launch||launch.archivedAt)continue;
  const {mint}=launch,source=state.devnetGenerationSources?.['protected-v3-launch:'+mint];
  if(!source||source.binding?.generationId!==descriptor.generationId)continue;
  const hash=pairedReceiptSource(state,descriptor,deployment,{mint,wallet,kind:'referral'});
  assert.equal(state.launches[mint],launch);
  records.push({launch,hash,slot:source.native.slot});
 }
 records.sort((a,b)=>a.launch.mint<b.launch.mint?-1:a.launch.mint>b.launch.mint?1:0);
 const scope=digest(['paired-discovery-v1',descriptor.generationId,descriptor.generationIdentityDigest,
  deployment.programId,deployment.authority,wallet,xUserId,
  records.map(({launch,hash,slot})=>[launch.mint,launch.creatorWallet,launch.xUserId??null,launch.signature,hash,slot])]);
 return{records,scope};
}
export async function pairedDiscoveryPage({state,descriptor,deployment,wallet,xUserId,cursor,connection}){
 const {records,scope}=pairedDiscoveryInventory({state,descriptor,deployment,wallet,xUserId});
 const after=record=>digest(['paired-discovery-after-v1',scope,record.launch.mint]);
 let first=0;
 if(cursor!==null){
  assert(typeof cursor==='string'&&/^[a-f0-9]{64}$/.test(cursor));
  first=records.findIndex((record,index)=>(index+1)%pageSize===0&&after(record)===cursor)+1;
  assert(first>0&&first<records.length,'Paired discovery inventory changed.');
 }
 const page=records.slice(first,first+pageSize),incomplete=first+page.length<records.length;
 const discovery={schemaVersion:1,scope,incomplete,nextCursor:incomplete?after(page.at(-1)):null};
 if(!page.length)return{discovery,entries:[]};
 const {programId}=deployment,minContextSlot=Math.max(...page.map(record=>record.slot));
 const result=await connection.getMultipleAccountsInfoAndContext(page.map(({launch})=>deriveMintAutomationV3(programId,launch.mint)),
  {commitment:'finalized',minContextSlot});
 assert(Number.isSafeInteger(result?.context?.slot)&&result.context.slot>=minContextSlot
  &&Array.isArray(result.value)&&result.value.length===page.length,'Incomplete native paired inventory.');
 const entries=[];
 for(const [index,{launch}]of page.entries()){
  const info=result.value[index],mint=launch.mint;
  const observed=automationRecipients(info,programId);
  const recipients=observed&&info.executable===false&&verifyMintAutomationV3(info,{programId,mint,creator:launch.creatorWallet,
   policy:deriveAgencyPolicyV3(programId,mint),recipients:observed})?observed:null;
  if(launch.creatorWallet===wallet||xUserId&&String(launch.xUserId)===xUserId||recipients?.slice(1).includes(wallet))
   entries.push({launch,recipients,automationSlot:result.context.slot});
 }
 return{discovery,entries};
}
