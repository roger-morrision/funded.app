import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {communityBankEvidence,communityFragmentedBankEvidence,communityBankDigest} from './community-bank-evidence.mjs';
import {decodeCommunityBankLayout} from './community-bank-layout.mjs';

const MAX_RESPONSE_BYTES=24000000,MAX_TOTAL_BYTES=48000000;
export class CommunityFragmentObserverError extends Error {
  constructor(cause){super('Original fragment observer failed; retain forensic inputs.',{cause});this.name='CommunityFragmentObserverError';}
}
async function readJson(response,budget){
  assert(response.ok,`Indexed community RPC HTTP ${response.status}`);let bytes;
  if(response.body?.getReader){const reader=response.body.getReader(),chunks=[];let size=0;
    try{while(true){const{value,done}=await reader.read();if(done)break;size+=value.byteLength;
      assert(size<=MAX_RESPONSE_BYTES&&budget.bytes+size<=MAX_TOTAL_BYTES,'Indexed community RPC byte bound exceeded.');chunks.push(value);}
      bytes=Buffer.concat(chunks);
    }finally{await reader.cancel();}
  }else bytes=Buffer.from(JSON.stringify(await response.json()));
  assert(bytes.length<=MAX_RESPONSE_BYTES&&(budget.bytes+=bytes.length)<=MAX_TOTAL_BYTES,'Indexed community RPC byte bound exceeded.');
  return JSON.parse(bytes.toString('utf8'));
}
function rawInfo(row){
  assert(row&&typeof row.owner==='string'&&row.executable===false&&Number.isSafeInteger(row.lamports)&&row.lamports>0
    &&Array.isArray(row.data)&&row.data.length===2&&row.data[1]==='base64'&&typeof row.data[0]==='string','Fragmented raw account header differs.');
  const data=Buffer.from(row.data[0],'base64');assert(data.toString('base64')===row.data[0],'Noncanonical fragmented bank bytes.');
  return{owner:new PublicKey(row.owner),executable:row.executable,lamports:row.lamports,data};
}

// The index supplies addresses only. Every raw fragment must independently name
// the same finalized slot and mint; a JSON-RPC batch alone guarantees neither.
export async function readIndexedCommunityBase({connection,mintKey,fetchImpl=fetch,retainEvidence=false,onProgress}){
  assert(onProgress===undefined||typeof onProgress==='function','Fragment forensic hook must be a function.');
  if(typeof connection.rpcEndpoint!=='string')return null;
  const endpoint=new URL(connection.rpcEndpoint);assert(['http:','https:'].includes(endpoint.protocol),'Invalid holder index RPC');
  const addresses=new Map(),pages=[],budget={bytes:0},started=performance.now();let mintField='mint',complete=false;
  const request=async body=>readJson(await fetchImpl(endpoint.href,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)}),budget);
  for(let page=1;page<=11;page++){
    assert(performance.now()-started<=45000,'Indexed community discovery time bound exceeded.');
    const body=()=>({jsonrpc:'2.0',id:1,method:'getTokenAccounts',params:{[mintField]:mintKey.toBase58(),page,limit:1000,displayOptions:{}}});
    let payload=await request(body());
    if(mintField==='mint'&&payload.error?.code===-32602&&/unknown field [`'"]?mint[`'"]?[, ]/i.test(payload.error.message)&&/\bmintAddress\b/.test(payload.error.message)){
      mintField='mintAddress';payload=await request(body());
    }
    assert(!payload.error,`Indexed community RPC error ${payload.error?.code}`);
    const rows=payload.result?.token_accounts;assert(Array.isArray(rows)&&rows.length<=1000,'Missing or unbounded indexed community account list');
    const pageAddresses=rows.map(row=>{const key=new PublicKey(row.address),address=key.toBase58();assert(row.address===address&&!addresses.has(address),'Community account pagination repeated or duplicated');addresses.set(address,key);return address;});
    assert(addresses.size<=10000&&performance.now()-started<=45000,'Community account discovery exceeds bounded complete census');
    pages.push({page,addresses:pageAddresses,sha256:communityBankDigest(pageAddresses)});
    if(rows.length===0){complete=true;break;}
  }
  assert(complete&&addresses.size>0,'Community account pagination is incomplete or empty');
  const keys=[...addresses.values()];if(keys.length>99)keys.sort((a,b)=>String(a)<String(b)?-1:String(a)>String(b)?1:0);let view,bankEvidence;
  if(keys.length<=99){
    view=await connection.getMultipleAccountsInfoAndContext([mintKey,...keys],{commitment:'finalized'});
  }else{
    const requests=Array.from({length:Math.ceil(keys.length/99)},(_,i)=>({jsonrpc:'2.0',id:i+1,method:'getMultipleAccounts',
      params:[[String(mintKey),...keys.slice(i*99,(i+1)*99).map(String)],{commitment:'finalized',encoding:'base64'}]}));
    const payload=await request(requests);
    if(onProgress)try{
      // Original parsed account responses only: never HTTP headers, endpoint or
      // transport credentials. This event cannot qualify a bank or an archive.
      const observation={phase:'indexed-fragments-received',forensicOnly:true,positiveEvidence:false,
        eligibilityMint:String(mintKey),commitment:'finalized',requests,
        observed:Array.isArray(payload)?payload.map(row=>({requestId:row?.id??null,slot:row?.result?.context?.slot??null})):[],response:payload};
      assert(Buffer.byteLength(JSON.stringify(observation))<=25000000,'Original fragment observation exceeds byte bound.');
      await onProgress(structuredClone(observation));
    }catch(cause){throw new CommunityFragmentObserverError(cause);}
    assert(Array.isArray(payload)&&payload.length===requests.length,'Fragmented bank response coverage differs.');
    const byId=new Map();for(const row of payload){assert(row?.jsonrpc==='2.0'&&Number.isSafeInteger(row.id)&&row.id>=1&&row.id<=requests.length&&!row.error&&!byId.has(row.id),'Fragmented bank RPC identity/error differs.');byId.set(row.id,row.result);}
    const fragments=requests.map(r=>{const result=byId.get(r.id);assert(Number.isSafeInteger(result?.context?.slot)&&result.context.slot>0
      &&Array.isArray(result.value)&&result.value.length===r.params[0].length,'Fragmented bank account/context coverage differs.');
      return{requestId:r.id,addresses:r.params[0],context:result.context,infos:result.value.map(rawInfo)};});
    bankEvidence=communityFragmentedBankEvidence({mintKey,fragments,discovery:{method:'getTokenAccounts',mintField,pageLimit:1000,
      completeThroughEmptyPage:true,pages,addressListSha256:communityBankDigest(keys.map(String))}});
    view={context:fragments[0].context,value:[fragments[0].infos[0],...fragments.flatMap(f=>f.infos.slice(1))]};
  }
  assert(Number.isSafeInteger(view?.context?.slot)&&view.context.slot>0&&view.value?.length===keys.length+1,'Community account context is incomplete');
  const mint=view.value[0],bytes=Buffer.from(mint?.data||[]);
  assert([TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>mint?.owner.equals(program))&&mint.executable===false,'Eligibility mint program/header differs');
  decodeCommunityBankLayout({data:bytes,programId:mint.owner,address:mintKey,kind:'mint'});
  assert(bytes.readUInt32LE(0)===0,'Eligibility mint authority must be disabled');
  const supply=bytes.readBigUInt64LE(36);assert(supply>0n,'Eligibility supply is empty');
  const accounts=view.value.slice(1).map((info,i)=>{const data=Buffer.from(info?.data||[]);
    assert(info?.owner.equals(mint.owner)&&info.executable===false,'Indexed community account program/header differs');
    decodeCommunityBankLayout({data,programId:info.owner,address:keys[i],kind:'account'});
    assert(new PublicKey(data.subarray(0,32)).equals(mintKey),'Indexed community account mint differs');
    return{account:String(keys[i]),wallet:String(new PublicKey(data.subarray(32,64))),balance:data.readBigUInt64LE(64)};
  });
  assert(accounts.reduce((sum,row)=>sum+row.balance,0n)===supply,'Indexed community accounts do not cover the full fixed supply');
  return{slot:view.context.slot,accounts,supply,...(retainEvidence?{bankEvidence:bankEvidence||communityBankEvidence({source:'indexed-atomic-bank',slot:view.context.slot,context:view.context,
    mintKey,mintInfo:mint,addresses:keys,infos:view.value.slice(1),sameBank:true})}:{})};
}
