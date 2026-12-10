import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';

const raw=info=>({owner:new PublicKey(info.owner).toBase58(),executable:info.executable,
  lamports:info.lamports??null,dataBase64:Buffer.from(info.data).toString('base64')});
const canonical=v=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
export const communityBankDigest=v=>createHash('sha256').update(canonical(v)).digest('hex');

// Split reads are forensic input only; version1 archival semantics stay intact.
export function communityBankEvidence({source,slot,context,mintKey,mintInfo,addresses,infos,sameBank}){
  return {version:1,source,sameBank,slot,mintContextSlot:sameBank?slot:null,
    readMethod:sameBank?'getMultipleAccountsInfoAndContext':'getAccountInfo+getProgramAccounts',commitment:'finalized',
    observedContext:{...context},mint:{address:String(mintKey),account:raw(mintInfo)},
    accounts:addresses.map((address,i)=>({address:String(address),account:raw(infos[i])}))};
}

export function communityFragmentedBankEvidence({mintKey,fragments,discovery}){
  const parts=fragments.map(f=>{
    const part={requestId:f.requestId,addresses:f.addresses.map(String),observedContext:{...f.context},
      mint:{address:String(mintKey),account:raw(f.infos[0])},
      accounts:f.addresses.slice(1).map((address,i)=>({address:String(address),account:raw(f.infos[i+1])}))};
    return {...part,sha256:communityBankDigest(part)};
  });
  const bank={version:2,source:'indexed-fragmented-bank',sameBank:true,slot:parts[0].observedContext.slot,
    mintContextSlot:parts[0].observedContext.slot,readMethod:'getMultipleAccounts-jsonrpc-batch',commitment:'finalized',
    observedContext:{...parts[0].observedContext},mint:parts[0].mint,accounts:parts.flatMap(f=>f.accounts),discovery,fragments:parts};
  verifyCommunityBankFragments(bank);return bank;
}

// Reconstruct provenance from retained inputs; neither sameBank nor a supplied
// digest can substitute for exact slots, mint bytes and complete partitions.
export function verifyCommunityBankFragments(bank){
  assert(bank?.version===2&&bank.source==='indexed-fragmented-bank'&&bank.sameBank===true
    &&bank.readMethod==='getMultipleAccounts-jsonrpc-batch'&&bank.commitment==='finalized', 'Fragmented bank provenance differs.');
  assert(Number.isSafeInteger(bank.slot)&&bank.slot>0&&bank.mintContextSlot===bank.slot&&bank.observedContext?.slot===bank.slot,
    'Fragmented bank common finalized context differs.');
  assert(Array.isArray(bank.accounts)&&bank.accounts.length>99&&bank.accounts.length<=10000,'Fragmented bank account count exceeds bound.');
  const addresses=bank.accounts.map(r=>{assert(new PublicKey(r.address).toBase58()===r.address);return r.address;});
  assert.deepEqual(addresses,[...new Set(addresses)].sort(),'Fragmented bank canonical account partition differs.');
  const d=bank.discovery;assert(d?.method==='getTokenAccounts'&&['mint','mintAddress'].includes(d.mintField)&&d.pageLimit===1000
    &&d.completeThroughEmptyPage===true&&Array.isArray(d.pages)&&d.pages.length>=2&&d.pages.length<=11,'Complete bounded index provenance required.');
  const discovered=[];
  d.pages.forEach((p,i)=>{assert(p.page===i+1&&Array.isArray(p.addresses)&&p.addresses.length<=1000
    &&(i===d.pages.length-1?p.addresses.length===0:p.addresses.length>0),'Index EMPTY-page provenance differs.');
    assert(p.sha256===communityBankDigest(p.addresses),'Index page address hash differs.');discovered.push(...p.addresses);});
  assert(discovered.length===addresses.length&&new Set(discovered).size===discovered.length
    &&communityBankDigest([...discovered].sort())===d.addressListSha256,'Index discovery completeness differs.');
  assert.deepEqual([...discovered].sort(),addresses,'Index addresses differ from raw bank partition.');
  assert(Array.isArray(bank.fragments)&&bank.fragments.length===Math.ceil(addresses.length/99)&&bank.fragments.length<=102,
    'Fragmented bank fragment coverage differs.');
  const flattened=[];
  bank.fragments.forEach((part,i)=>{
    const{sha256,...content}=part;assert(sha256===communityBankDigest(content),'Fragmented bank fragment hash differs.');
    assert(part.requestId===i+1&&part.observedContext?.slot===bank.slot,'Fragmented bank slot/request identity differs.');
    assert.deepEqual(part.mint,bank.mint,'Fragmented bank repeated mint differs.');
    assert.deepEqual(part.addresses,[bank.mint.address,...addresses.slice(i*99,(i+1)*99)],'Fragmented bank requested partition differs.');
    assert(Array.isArray(part.accounts)&&part.accounts.length===part.addresses.length-1,'Fragmented bank account coverage differs.');
    assert.deepEqual(part.accounts.map(r=>r.address),part.addresses.slice(1),'Fragmented bank response partition differs.');
    flattened.push(...part.accounts);
  });
  assert.deepEqual(flattened,bank.accounts,'Fragmented bank flattened raw inputs differ.');return bank;
}
