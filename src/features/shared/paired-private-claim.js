import bs58 from 'bs58';
import {walletClaimSigner} from './wallet-claim.js';
import {lamportsToSol} from './claim-all-loop.js';
import {formatUnits,samePairedScope,assertPairedListingCurrent,selectionKey} from './paired-claims.js';
import {savedPairedApproval,verifyPairedPrompt} from './paired-private-wire.js';

const active=new Map(),ids=['preparationId','intentId','messageHash'];
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const amount=s=>typeof s==='string'&&/^[1-9]\d{0,19}$/.test(s)&&BigInt(s)<2n**64n;
const check=ok=>{if(!ok)throw Error('The saved pair-token claim changed. Refresh your rewards before continuing.');};
const prompt='awaiting-wallet-signature';
const refs=({preparationId,intentId,messageHash})=>({preparationId,intentId,messageHash});
const pending={status:'verification-pending'};

function validate(items,data,mint,kind,retained=false){
  check(Array.isArray(items)&&items.length<=(kind==='creator'?1:3));
  for(const key of [...ids,'level']){
    const values=items.filter(i=>key!=='preparationId'||i.status!=='unsealed').map(i=>i[key]);
    check(new Set(values).size===values.length);
  }
  return items.map(item=>{
    check(item.schemaVersion===1&&item.financialAdmission===false&&item.kind===kind&&item.wallet===data.wallet&&item.mint===mint
      &&(kind==='creator'?item.level===null:[1,2,3].includes(item.level))
      &&ids.every(k=>k==='preparationId'&&item.status==='unsealed'?item[k]===null:hex(item[k]))
      &&amount(item.intendedAmountUnits)&&amount(item.networkFeeLamports)
      &&[prompt,'prepared','unsealed','wallet-archived','uninvoked','expired','recovery-only'].includes(item.status));
    const rows=data.claims.filter(r=>r.kind===kind&&r.mint===mint&&(r.level??null)===item.level);
    if(retained&&!rows.length)return;
    const row=rows[0];
    check(rows.length===1&&row.quoteMint===item.quoteMint&&row.decimals===item.decimals&&row.tokenProgram===item.tokenProgram);
    if(!retained&&item.status===prompt)check(!row.recovery&&row.claimableUnits===item.intendedAmountUnits&&amount(item.maximumWalletDebitLamports));
    return row;
  });
}

function terminal(result,item,approval){
  if(!['paid','failed'].includes(result.status))return pending;
  check(result.quoteMint===item.quoteMint&&result.decimals===item.decimals&&result.tokenProgram===item.tokenProgram
    &&typeof result.signature==='string'&&bs58.decode(result.signature).length===64&&(!approval||approval.signature===result.signature));
  if(result.status==='failed'){
    check(result.networkFeeLamports===item.networkFeeLamports&&Number.isSafeInteger(result.transactionSlot)&&result.transactionSlot>0);
    return result;
  }
  check(['mint','wallet','level','kind'].every(k=>result[k]===item[k])&&result.amountUnits===item.intendedAmountUnits);
  return result;
}

async function run({appState,session,data,kind,mint,assertCurrent,ensureSession,request,inspect},key){
  const generationId=data.receiptGeneration,wallet=session.address,scope=data.receiptScope,deployment=data.pairedDeployment;
  const current=()=>{assertCurrent(session);check(session.address===wallet&&appState.EXPLORE_CLUSTER==='devnet');};
  current();
  check(['creator','referral'].includes(kind)&&data.wallet===wallet&&samePairedScope(data,data)&&data.kinds[kind]===true);
  if(!inspect&&!await ensureSession(session))throw Error('Sign in with your wallet again to claim.');
  const storage=appState.pairedClaimApprovalStorage??globalThis.localStorage;
  let snapshot=storage.getItem(key);
  const guard=()=>{current();check(storage.getItem(key)===snapshot);};
  const persist=value=>{
    guard();
    const text=value===null?null:JSON.stringify(value);
    if(text===null)storage.removeItem(key);else storage.setItem(key,text);
    check(storage.getItem(key)===text);snapshot=text;
  };
  function recheck(){
    guard();assertPairedListingCurrent(appState,data);
  }
  async function post(action,item,approval){
    recheck();
    const body={schemaVersion:1,action,...(item?{generationId,...refs(item)}:{}),
      ...(action==='submit-wallet'?{walletTransactionBase64:approval.transactionBase64}:{})};
    const {data:reply}=await request('/api/tokens/'+encodeURIComponent(mint)+'/paired-claim/'+kind,{method:'POST',body});
    recheck();
    check(reply?.schemaVersion===1&&reply.mode==='paired-private-v1'&&reply.financialAdmission===false
      &&reply.generationId===generationId&&reply.receiptScope===scope&&reply.pairedDeployment?.authority===deployment.authority
      &&reply.pairedDeployment?.programId===deployment.programId&&reply.wallet===wallet&&reply.mint===mint&&reply.kind===kind&&Array.isArray(reply.results));
    if(action==='prepare')return reply.results;
    const [r]=reply.results;
    check(reply.results.length===1&&r.schemaVersion===1&&r.financialAdmission===false&&ids.every(k=>r[k]===item[k]));
    if(action==='submit-wallet')check(r.status==='wallet-archived'||r.status==='recovery-only'&&r.originalOnly===true);
    else check(r.originalOnly===true&&['verification-pending','paid','failed','prepared','wallet-archived','expired'].includes(r.status));
    return r;
  }

  async function advance(record,restarted){
    const {item}=record;
    check(record.version===1&&record.generationId===generationId&&record.scope===scope
      &&record.authority===deployment.authority&&record.programId===deployment.programId
      &&['approving','archiving','executing','recovering'].includes(record.stage));
    const approval=item.status===prompt?await savedPairedApproval(storage,generationId,item,deployment):null;
    guard();
    let r;
    try{
      if(restarted||record.stage==='recovering'){
        r=await post('recover',item);
        // The primary proves unsigned expiry for this exact selector. A
        // delayed wallet response can have arrived during the recovery read.
        if(r.status==='expired'&&record.stage==='approving'&&item.status===prompt&&!approval
          &&!await savedPairedApproval(storage,generationId,item,deployment))return r;
        // Once an execution might have been requested, inspection is the only
        // permitted action. Absence of a signature is never proof of non-use.
        if(inspect||['executing','recovering'].includes(record.stage)||!approval||!['prepared','wallet-archived'].includes(r.status))
          return terminal(r,item,approval);
      }
      if(item.status===prompt&&r?.status!=='wallet-archived'){
        check(approval);record.stage='archiving';persist(record);
        r=await post('submit-wallet',item,approval);
        if(r.status==='recovery-only'){
          record.stage='recovering';persist(record);return pending;
        }
      }
      recheck();
      record.stage='executing';persist(record);
      r=await post('execute',item);
      return terminal(r,item,approval);
    }catch{
      // The durable selector survives a lost or unverifiable acknowledgement.
      return pending;
    }
  }

  recheck();
  if(inspect)check(snapshot!==null&&snapshot===JSON.stringify(inspect));
  if(snapshot!==null){
    const saved=JSON.parse(snapshot),{item}=saved;
    // The current ledger can already have advanced, including to zero.
    validate([item],data,mint,kind,true);
    const result=await advance(saved,true);
    if(result!==pending)persist(null);
    if(inspect)return result;
    if(result.status==='expired')throw Error('The unsigned approval expired. Claim again to request a new approval.');
    if(result.status==='failed')throw Error('The original pair-token transaction failed.');
    return result;
  }
  const items=await post('prepare'),rows=validate(items,data,mint,kind);
  if(!items.length)return pending;
  // An inspection can contain unsigned levels alongside approved originals.
  // Never let a deferred level hide an existing approval or request a new one.
  const prompts=items.every(i=>i.status===prompt)?items:[];
  const actionable=items.map((item,n)=>({item,row:rows[n]}))
    .filter(({item})=>prompts.length||!['prepared','unsealed',prompt].includes(item.status));
  if(!actionable.length)return pending;
  const maximum=prompts.reduce((sum,i)=>sum+BigInt(i.maximumWalletDebitLamports),0n);
  for(const item of prompts){
    if(await verifyPairedPrompt(appState,item,deployment)<maximum)
      throw Error('You need '+lamportsToSol(maximum)+' SOL to cover the network fee and possible account rent.');
  }
  let paid=0n;
  for(const {item,row} of actionable){
    const record={version:1,generationId,scope,authority:deployment.authority,programId:deployment.programId,item,
      stage:item.status===prompt?'approving':['wallet-archived','uninvoked'].includes(item.status)?'executing':'recovering'};
    if(item.status===prompt){
      const sign=walletClaimSigner(appState,session,{onApprovalRequested:async()=>{
        recheck();
        appState.showToast?.('Receive '+formatUnits(item.intendedAmountUnits,item.decimals)+' '+row.symbol+
          '. Network fee '+lamportsToSol(item.networkFeeLamports)+' SOL. Maximum with possible account rent '+lamportsToSol(item.maximumWalletDebitLamports)+' SOL.');
        persist(record);
      }});
      try{
        await sign([{pairedClaimOriginal:true,wallet,mint,generationId,cluster:'devnet',transactions:[{pairedClaimOriginal:true,
          intentId:item.intentId,phase:'funding',blockhash:item.blockhash,lastValidBlockHeight:item.lastValidBlockHeight,transactionBase64:item.unsignedTransactionBase64}]}]);
      }catch(error){
        if(snapshot!==null&&error.code===4001&&!await savedPairedApproval(storage,generationId,item,deployment))persist(null);
        if(!paid)throw error;
        return {status:'partial',amountUnits:String(paid)};
      }
      if(snapshot===null)persist(record); // A previously retained v1 approval.
      recheck();
    }else persist(record);
    const r=await advance(record,false);
    if(r===pending)return paid?{status:'partial',amountUnits:String(paid)}:pending;
    persist(null);
    if(r.status==='failed'){
      if(paid)return {status:'partial',amountUnits:String(paid)};
      throw Error('The original pair-token transaction failed.');
    }
    paid+=BigInt(r.amountUnits);
  }
  return {status:actionable.length===items.length?'paid':'partial',amountUnits:String(paid)};
}

export function claimPrivatePaired(options){
  const {session,kind,mint}=options;
  const key=selectionKey(session.address,kind,mint);
  const prior=active.get(key);
  if(prior)return !options.inspect&&!prior.inspect&&samePairedScope(options.data,prior.data)?prior.claim:Promise.resolve(pending);
  const start=()=>run(options,key);
  const claim=(globalThis.navigator?.locks?.request?navigator.locks.request(key,{ifAvailable:true},lock=>lock?start():pending):start())
    .finally(()=>active.delete(key));
  active.set(key,{claim,data:options.data,inspect:options.inspect});
  return claim;
}
