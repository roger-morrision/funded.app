import assert from 'node:assert/strict';
import {PublicKey} from '@solana/web3.js';
import {SOLANA_GENESIS} from '../solana-network.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {SharedRpcConnection} from './rpc-connection.mjs';
import {requireMainnetLaunchAdmission,exactLaunchObject,mainnetLaunchDigest} from './mainnet-launch-admission.mjs';
import {createMainnetLaunchPostgresStore,requireMainnetLaunchPostgres} from './mainnet-launch-postgres.mjs';
import {prepareMainnetLaunch,savePreparedMainnetLaunch,reconstructPreparedMainnetLaunch} from './mainnet-launch-preparation.mjs';
import {assembleMainnetLaunchSignatures} from './mainnet-launch-signatures.mjs';
import {handoffMainnetLaunchSignatures,verifyFreshUnsignedMainnetLaunch} from './mainnet-launch-handoff.mjs';
import {preserveMainnetLaunchProgress} from './mainnet-launch-original-preservation.mjs';
import {registerMainnetLaunch} from './mainnet-launch-registration.mjs';

const disabled=Object.freeze({signingEnabled:false,transportAllowed:false,financialAdmission:false,activationAuthorized:false});
const unavailable=()=>Object.assign(Error('Launch application unavailable.'),{code:'LAUNCH_UNAVAILABLE'});

// Restored rows can predate this process. A status label cannot substitute
// for the verified wire, finality record and the matching launch projection.
function verifyProgress(row,record){
  const {proposal:p,signature,finalized,finalizedFailure:failure}=row;
  preserveMainnetLaunchProgress(row,row);
  if(row.transactionBase64===undefined){
    assert(row.status==='prepared'&&signature===undefined&&row.signedWireSha256===undefined
      &&finalized===undefined&&failure===undefined&&record===undefined);
    return;
  }
  const validSlot=value=>Number.isSafeInteger(value)&&value>=p.lifetime.minContextSlot;
  if(row.status==='registered'){
    assert(failure===undefined&&finalized?.signature===signature&&finalized.messageHash===p.messageHash&&validSlot(finalized.slot));
    assert(record?.onchainVerified===true&&record.cluster==='mainnet-beta'&&record.genesisHash===SOLANA_GENESIS['mainnet-beta']
      &&record.signature===signature&&record.slot===finalized.slot&&record.mint===p.terms.mint
      &&record.creatorWallet===p.terms.creator&&record.feePayer===p.terms.creator&&record.creator===p.addresses.router
      &&record.launchProposalHash===p.proposalHash&&record.launchIntentHash===p.intentHash
      &&record.pumpFeeRoute?.transaction===signature&&record.pumpFeeRoute.programId===p.context.programId
      &&record.pumpFeeRoute.router===p.addresses.router&&record.pumpFeeRoute.verified===true);
    return;
  }
  assert(record===undefined&&finalized===undefined);
  if(row.status==='original-finalized-failed'){
    assert(failure?.signature===signature&&validSlot(failure.slot)&&failure.status?.slot===failure.slot
      &&failure.status.confirmationStatus==='finalized'&&failure.transactionError!=null);
    assert.deepEqual(failure.status.err,failure.transactionError);
  }else assert(row.status==='original-awaiting-finality'&&failure===undefined);
}

function databaseName(value){
  try{
    const url=new URL(value),name=decodeURIComponent(url.pathname.slice(1));
    assert(['postgresql:','postgres:'].includes(url.protocol)&&name&&!name.includes('/'));
    assert(!url.searchParams.has('database')&&!url.searchParams.has('dbname'));
    return name;
  }catch{throw Error('An explicit isolated PostgreSQL database name is required.');}
}

// No private signing or transport capability enters this application. The
// independent HTTP write policy must also admit a route before dispatch.
export function createMainnetLaunchRuntime(options){
  if(options.cluster!=='mainnet-beta')return null;
  const {env}=options,raw=env.FUNDED_MAINNET_LAUNCH_DEPLOYMENT;
  if(!raw)return null;
  let deployment,admission,origin;
  const admit=()=>requireMainnetLaunchAdmission({deployment,env,operation:'prepare'});
  let store,connection,now,started=false,stopped=false,closing;
  const pending=new Set();
  function own(name,work){
    const promise=trackProcessOperation(name,work);
    pending.add(promise);
    const done=()=>pending.delete(promise);
    void promise.then(done,done);
    return promise;
  }
  async function drain(){while(pending.size)await Promise.allSettled([...pending]);}
  function stop(){stopped=true;}
  function close(){
    stop();
    return closing??=drain().then(()=>store?.close());
  }
  function start(){
    return own('mainnet-launch-start',async()=>{
      assert(!stopped&&!store);
      deployment=JSON.parse(raw);
      admission=admit();
      const databaseUrl=env.FUNDED_MAINNET_LAUNCH_DATABASE_URL;
      assert(!env.FUNDED_STORE_PATH&&databaseName(databaseUrl)!==databaseName(env.DATABASE_URL),
        'Mainnet launch requires an isolated provisioned PostgreSQL database.');
      origin=new URL(env.PUBLIC_APP_URL).origin;
      assert(origin.startsWith('https://')&&[origin,origin+'/'].includes(env.PUBLIC_APP_URL),'Exact HTTPS application origin required.');
      store=createMainnetLaunchPostgresStore({databaseUrl,deployment,env});
      // This read checks the provisioned schema and transaction durability.
      // Startup rollback owns the store even if the probe or RPC setup fails.
      await store.read();
      requireMainnetLaunchPostgres(store,admit());
      now=options.now??Date.now;
      connection=options.connectionFactory?options.connectionFactory():new SharedRpcConnection(options.solanaRpcUrl,'finalized');
      started=true;
    });
  }
  function execute(action,authorize){
    return own('mainnet-launch-request',async()=>{
      if(!started||stopped)throw unavailable();
      requireMainnetLaunchPostgres(store,admit());
      const {wallet,request,checkSession}=await authorize();
      const common={store,connection,deployment,env,now};
      if(action==='prepare'){
        assert.equal(request.creator,wallet);
        const prepared=await prepareMainnetLaunch({...common,request});
        await checkSession();
        const ack=await savePreparedMainnetLaunch({...common,prepared,beforeSave:checkSession});
        const {terms,intentHash,messageHash,proposalHash,requiredSigners,unsignedTransactionBase64,economics,intent}=prepared;
        assert.equal(ack.intentHash,intentHash);assert.equal(ack.messageHash,messageHash);
        await checkSession();
        assert(now()<Date.parse(intent.expiresAt),'Expired committed proposal requires recovery.');
        return {...ack,...disabled,mint:terms.mint,proposalHash,requiredSigners,unsignedTransactionBase64,economics,
          expiresAt:intent.expiresAt,transactionHash:mainnetLaunchDigest(Buffer.from(unsignedTransactionBase64,'base64'))};
      }
      assert(['handoff','recover','register'].includes(action));
      if(action!=='handoff')exactLaunchObject(request,action==='recover'?['mint']:['mint','intentHash','proposalHash']);
      const {mint}=request;
      assert.equal(new PublicKey(mint).toBase58(),mint);
      const state=await store.read(),row=state.mainnetLaunchIntents?.[mint],proposal=row?.proposal;
      if(!proposal||proposal.terms.creator!==wallet)throw Object.assign(Error('No original.'),{code:'LAUNCH_NOT_FOUND'});
      const {proposalHash,...body}=proposal;
      assert.equal(mainnetLaunchDigest(body),proposalHash);
      assert.equal(proposal.intent.admissionHash,admission.admissionHash);
      assert.equal(proposal.terms.mint,mint);
      reconstructPreparedMainnetLaunch(proposal);
      verifyProgress(row,state.launches?.[mint]);
      await checkSession();
      if(action==='handoff'){
        const result=await handoffMainnetLaunchSignatures({...common,request});
        await checkSession();
        const {transactionBase64,...receipt}=result;
        return {...receipt,mint};
      }
      const original=Object.fromEntries(['unsignedTransactionBase64','messageHash','intentHash','proposalHash','requiredSigners'].map(k=>[k,proposal[k]]));
      const wire=row.transactionBase64??row.signatureHandoff?.transactionBase64??proposal.unsignedTransactionBase64;
      const assembled=assembleMainnetLaunchSignatures({original,baseTransactionBase64:wire});
      if(row.transactionBase64!==undefined)assert.equal(row.signedWireSha256,assembled.transactionHash);
      else if(row.signatureHandoff)assert.equal(row.signatureHandoff.transactionHash,assembled.transactionHash);
      const {intentHash,messageHash,transactionHash,missingSigners,cryptographicallyComplete}=assembled;
      const identity={mint,intentHash,proposalHash};
      if(action==='register'){
        assert.equal(request.intentHash,intentHash);assert.equal(request.proposalHash,proposalHash);
        assert(cryptographicallyComplete,'A complete durable original is required.');
        const record=await registerMainnetLaunch({...common,request:{...identity,transactionBase64:wire},beforePublish:checkSession});
        await checkSession();
        return {...identity,...disabled,status:'registered',signature:record.signature};
      }
      // Never return archived signed bytes, credentials or a fresh blockhash.
      const expiresAt=proposal.intent.expiresAt;
      let unsigned;
      if(row.status==='prepared'&&row.signatureHandoff===undefined&&now()<Date.parse(expiresAt)){
        await verifyFreshUnsignedMainnetLaunch({...common,proposal});
        await checkSession();
        if(now()<Date.parse(expiresAt))unsigned={unsignedTransactionBase64:proposal.unsignedTransactionBase64,
          requiredSigners:proposal.requiredSigners,economics:proposal.economics};
      }
      return {...identity,...disabled,...unsigned,status:row.status,signature:row.signature??null,
        messageHash,transactionHash,missingSigners,cryptographicallyComplete,expiresAt,expired:now()>=Date.parse(expiresAt)};
    });
  }
  return Object.freeze({get origin(){return origin;},start,execute,stop,drain,close});
}
