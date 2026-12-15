import {postStandardLaunch} from './custody-launch-client.mjs';
import {validateAgencyRules} from '../config/agency-rules.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { PROTOCOL_FEE_SPLIT } from '../config/protocol-fee-split.js';
import { activeProtocolFeeSplit } from './active-protocol-fee.mjs';
import { verifyFeeRouterAccount } from '../fee-router.js';
import { readProgramDataEvidence, DEVNET_GENESIS_HASH } from './automatic-reward-chain.mjs';
import { rewardServiceHealth } from './reward-service-health.mjs';
import {readAgencyDeployment,agencyWorkerHealth,agencyBuybackWorkerHealth} from './agency-deployment.mjs';
import {MARKETING_AGENCY_POLICY} from '../config/marketing-agency.js';
import {readAgencyBuybackReadiness} from './agency-buyback-readiness.mjs';
import {createMainnetLaunchReadiness} from './mainnet-launch-readiness.mjs';
import {configuredDevnetProgram} from '../configured-devnet-program.js';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {requireDevnetResetPreview,devnetResetPreviewReport} from './devnet-reset-preview.mjs';
import {assertDevnetGenerationRuntimeMode} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';

// This exact Devnet ProgramData was verified against the tested protected V3
// binary and exercised with finalized disposable-wallet payouts. An operator
// setting cannot make older, unprotected program bytes eligible for launches.
// 2026-11-19: the router rebuilt from commit ae6fb256 and upgraded in
// place (AGENCY_REVIEWED_BINARY; slot 523842644). Devnet only.
// 2026-11-28: router rebuilt from clean commit 7f70cc29 (pinned SBF toolchain,
// binary sha256 6b51c94c...; 1230568 bytes) and upgraded in place (slot 527212716).
export const PROTECTED_V3_PROGRAM_DATA_SHA256 =
  '7e06c5c013926dce5a154ee450f86dbf8a8a8c20730a3c40c2898a0cfa2ed80c';
export const V3_BENEFICIARY_ROUTING_ON_CHAIN_ENFORCED = true;
export const V3_BENEFICIARY_RELEASE_BLOCKER =
  'Protected V3 beneficiary rules require the exact reviewed Devnet program bytes';

export function createV3LaunchConfig({ solanaCluster, solanaRpcUrl, automaticRewardStore, store,
  v3AuthorityKeypair, env = process.env, generationAdmission=null,
  // Finalized ProgramData and lookup reads occasionally exceed eight seconds
  // on the reviewed Devnet RPC. Keep the bound while allowing the full proof.
  verificationTimeoutMs = 30000,
  connectionFactory = (url, { signal } = {}) => new Connection(url, {
    commitment:'finalized', disableRetryOnRateLimit:true,
    fetch:(target, options) => fetch(target, { ...options,
      signal:options?.signal ? AbortSignal.any([signal,options.signal]) : signal }),
  }),
  programEvidence = readProgramDataEvidence, verifyRouter = verifyFeeRouterAccount,readAgency=readAgencyDeployment,
  readBuybackReadiness=readAgencyBuybackReadiness }) {
  const runtime=assertDevnetGenerationRuntimeMode({env});
  const resetPreview=requireDevnetResetPreview(env);
  if(generationAdmission)requireDevnetGenerationAdmission(generationAdmission);
  if(runtime==='custody-api'){
    // Only the primary Standard producer can supply readiness. The selected
    // reader has no legacy authority and cannot declare a new launch ready.
    const actual=requireDevnetGenerationAdmission(generationAdmission);
    if(solanaCluster!=='devnet'||actual.context.custodyBootstrap||actual.context.residentBootstrap
      ||actual.context.priceBootstrap||assertDevnetGenerationRuntimeMode({env:actual.context.env})!=='custody-api')
      throw Error('Selected launch configuration requires the Devnet app reader.');
    return async()=>{
      generationAdmission.assertStoreBindings({store});
      await generationAdmission.assertReleaseCurrent();
      try{return await postStandardLaunch({generation:generationAdmission,store,action:'config',input:{}});}catch{}
      return {ready:false,cluster:solanaCluster,generationAdmission:generationAdmission.publicDescriptor(),
        programId:actual.policy.generation.deployment.programId,initialAuthority:actual.policy.generation.deployment.authority,
        beneficiaryRoutingOnChainEnforced:false,atomicLaunchV1:{enabled:false},
        reasons:['New launches require approved platform economics and private router initialization.']};
    };
  }
  if(resetPreview){
    if(solanaCluster!=='devnet')throw Error('Devnet reset preview requires Devnet launch context.');
    return async()=>({...devnetResetPreviewReport(env),...(generationAdmission?{generationAdmission:generationAdmission.publicDescriptor()}:{}),programId:env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID||null,
      initialAuthority:null,beneficiaryRoutingOnChainEnforced:false,protocolSplit:PROTOCOL_FEE_SPLIT,atomicLaunchV1:{enabled:false}});
  }
  if(solanaCluster==='mainnet-beta')return createMainnetLaunchReadiness({env,store,solanaRpcUrl,
    connectionFactory,verificationTimeoutMs});
  let pending;
  let onchainProof = null;
  const check = async () => {
    const reasons = [];
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
    const approvedHash = String(env.FUNDED_V3_PROGRAM_DATA_SHA256 || '').trim().toLowerCase();
    const agencyEnabled=env.FUNDED_V3_AGENCY_ENABLED==='true';let agencyDeployment=null;
    let buybackReadiness={ready:false,reason:'Agency deployment and worker readiness are unverified.'};
    let beneficiaryRoutingOnChainEnforced = !agencyEnabled&&V3_BENEFICIARY_ROUTING_ON_CHAIN_ENFORCED
      && approvedHash === PROTECTED_V3_PROGRAM_DATA_SHA256;
    if (!beneficiaryRoutingOnChainEnforced&&!agencyEnabled) reasons.push(V3_BENEFICIARY_RELEASE_BLOCKER);
    if(agencyEnabled&&env.FUNDED_V3_AGENCY_NORMAL_FLOWS_ENABLED!=='true')reasons.push('Agency normal flows await verified Devnet acceptance');
    if (solanaCluster !== 'devnet') reasons.push('V3 launches require Devnet');
    for (const [name, label] of [
      ['FUNDED_V3_LAUNCH_ENABLED', 'V3 launch registration'],
      ['FUNDED_V3_COLLECTION_ENABLED', 'V3 fee collection'],
      ['FUNDED_V3_SETTLEMENT_ENABLED', 'V3 settlement'],
    ]) if (env[name] !== 'true') reasons.push(`${label} is disabled`);
    if (env.FUNDED_V3_HOLDER_WORKER_ENABLED !== 'true')
      reasons.push('V3 holder payout worker is disabled');
    else {
      try {
        const workerState=await (automaticRewardStore.readWorkerHealth?.() || automaticRewardStore.read());
        const health = rewardServiceHealth(workerState.serviceStatus);
        if (!health.healthy) reasons.push('V3 holder payout worker has no fresh verified readiness');
      } catch { reasons.push('V3 holder payout worker readiness is unavailable'); }
    }
    if (env.FUNDED_V3_BUYBACK_ENABLED !== 'true') reasons.push('V3 buyback route is disabled');
    const lookupAddresses = [env.FUNDED_LAUNCH_RESERVE_LOOKUP_TABLE,
      env.FUNDED_V3_BUYBACK_LOOKUP_TABLE];
    if (lookupAddresses.some(value => {
      if (!value) return true;
      try { new PublicKey(value); return false; } catch { return true; }
    })) reasons.push('V3 launch reserve and buyback lookup tables are not configured');
    if (!programId || !/^[a-f0-9]{64}$/.test(approvedHash)) reasons.push('Approved V3 program is not configured');
    let authority = null;
    try { if(solanaCluster==='devnet')authority = v3AuthorityKeypair?.(); } catch { reasons.push('V3 authority signer is invalid'); }
    if (!authority?.publicKey) reasons.push('V3 authority signer is unavailable');
    if (!reasons.length) {
      try {
        // Public capability reads arrive in bursts from every page. Reuse only
        // a successful finalized on-chain proof for 30 seconds. Worker health
        // and published fee policy remain fresh, and launch registration still
        // verifies the mint router independently before accepting a write.
        const proofKey=JSON.stringify([programId,approvedHash,authority.publicKey.toBase58(),
          ...lookupAddresses,agencyEnabled]);
        if(onchainProof?.key!==proofKey)onchainProof=null;
        let proof=onchainProof?.key===proofKey&&onchainProof.expiresAt>Date.now()
          ?onchainProof.value:null;
        if(!proof){
          const controller=new AbortController();let timer;
          try{
            const connection=connectionFactory(solanaRpcUrl,{signal:controller.signal});
            const programRead=trackProcessOperation('devnet-launch-program',()=>programEvidence(connection,programId));
            const routerRead=trackProcessOperation('devnet-launch-router',()=>verifyRouter({connection,programId,commitment:'finalized'}));
            const checks=Promise.all([
              trackProcessOperation('devnet-launch-genesis',()=>connection.getGenesisHash()),programRead,routerRead,
              ...lookupAddresses.map(address=>trackProcessOperation('devnet-launch-lookup',
                ()=>connection.getAddressLookupTable(new PublicKey(address),{commitment:'finalized'}))),
              agencyEnabled?trackProcessOperation('devnet-launch-agency',()=>readAgency({connection,programId,approvedHash,authority:authority.publicKey,
                readProgram:()=>programRead,verifyRouter:()=>routerRead})):null,
              agencyEnabled?trackProcessOperation('devnet-launch-buyback-readiness',()=>readBuybackReadiness({connection,programId,env})):null,
            ]);
            // Slow RPC must close readiness rather than leaving capability
            // requests pending. Failed or incomplete proofs are never cached.
            proof=await Promise.race([checks,new Promise((_,reject)=>{timer=setTimeout(()=>{
              controller.abort();reject(new Error('V3 verification timed out'));
            },verificationTimeoutMs);})]);
            const [genesis,evidence,router,reserveLookup,buybackLookup,agency]=proof;
            if(genesis===DEVNET_GENESIS_HASH&&evidence.account?.executable
              &&evidence.sha256===approvedHash&&router.verified
              &&router.authority.equals(authority.publicKey)
              &&reserveLookup.value&&buybackLookup.value
              &&reserveLookup.value.state.deactivationSlot===BigInt('18446744073709551615')
              &&buybackLookup.value.state.deactivationSlot===BigInt('18446744073709551615')
              &&(!agencyEnabled||agency?.verified===true))
              onchainProof={key:proofKey,value:proof,expiresAt:Date.now()+30000};
          }finally{clearTimeout(timer);controller.abort();}
        }
        const [genesis,evidence,router,reserveLookup,buybackLookup,agency,priceReadiness]=proof;
        const agencyState=agencyEnabled&&store?await store.read():null;
        if (genesis !== DEVNET_GENESIS_HASH || !evidence.account?.executable
          || evidence.sha256 !== approvedHash || !router.verified
          || !router.authority.equals(authority.publicKey)) reasons.push('Approved V3 program or authority is not verified on Devnet');
        if (!reserveLookup.value || !buybackLookup.value
          || reserveLookup.value.state.deactivationSlot !== BigInt('18446744073709551615')
          || buybackLookup.value.state.deactivationSlot !== BigInt('18446744073709551615'))
          reasons.push('V3 launch reserve or buyback lookup table is not active on Devnet');
        if(agencyEnabled){
          agencyDeployment=agency;beneficiaryRoutingOnChainEnforced=agency?.verified===true;
          if(agency.rules?.source==='on-chain-snapshot'){
            const published=agencyState?.adminSettings?.protocolFeePolicy;
            if(published?.configRevision!==agency.revision||!published?.rules
              ||JSON.stringify(validateAgencyRules(published.rules))!==JSON.stringify(validateAgencyRules(agency.rules)))
              reasons.push('Published launch settings differ from the verified on-chain configuration');
          }

          const health={programId,approvedHash,authority:authority.publicKey.toBase58(),revision:agency.revision,build:env.FUNDED_BUILD_ID};
          const buybacksReady=env.FUNDED_V3_AGENCY_BUYBACK_ENABLED==='true'&&agencyBuybackWorkerHealth(agencyState||{},health);
          const fullReady=env.X_POST_ENABLED==='true'&&env.X_POST_ACCOUNT_STATUS==='active'&&agencyWorkerHealth(agencyState||{},health);
          buybackReadiness=buybacksReady||fullReady?priceReadiness:
            {ready:false,reason:'Milestone buyback worker has no fresh verified readiness.'};
          // Optional agency execution may be intentionally paused while normal
          // launches, fee settlement and RICH buybacks remain available.
          const agencyWorkerRequired=env.FUNDED_V3_AGENCY_BUYBACK_ENABLED==='true'
            ||env.X_POST_ENABLED==='true'&&env.X_POST_ACCOUNT_STATUS==='active';
          if(agencyWorkerRequired&&!buybacksReady&&!fullReady)
            reasons.push('Agency worker has no fresh matching verified deployment readiness');
        }
      } catch { reasons.push('V3 program verification is unavailable'); }
    }
    const savedSplit = store ? await activeProtocolFeeSplit(store).catch(() => null) : PROTOCOL_FEE_SPLIT;
    const protocolSplit=agencyDeployment?.protocolSplit||savedSplit;
    if(agencyDeployment&&JSON.stringify(protocolSplit)!==JSON.stringify(savedSplit))reasons.push('Published fee policy differs from the verified agency configuration');
    return { ready:reasons.length === 0 && Boolean(protocolSplit), cluster:solanaCluster,
      ...(reasons.length===0&&protocolSplit&&agencyDeployment?.verified===true
        &&env.FUNDED_ATOMIC_LAUNCH_V1_ENABLED==='true'
        &&configuredDevnetProgram(solanaCluster,programId)?.atomicLaunchV1===true
        &&configuredDevnetProgram(solanaCluster,programId)?.programDataSha256===approvedHash
        ?{atomicLaunchV1:{enabled:true,version:1}}:{}),
      beneficiaryRoutingOnChainEnforced,
      programId:programId || null, initialAuthority:authority?.publicKey.toBase58() || null,
      protocolSplit:protocolSplit || PROTOCOL_FEE_SPLIT,
      ...(agencyDeployment?{agency:{version:MARKETING_AGENCY_POLICY.version,configRevision:agencyDeployment.revision,buybacks:buybackReadiness,...(agencyDeployment.rules?{rules:agencyDeployment.rules}:{})}}:{}),
      reasons:protocolSplit ? reasons : [...reasons, 'Active fee policy is unavailable'] };
  };
  // Concurrent capability and launch requests share only in-flight evidence.
  // Every later check reads fresh policy, worker health and finalized accounts.
  return () => pending ||= check().finally(() => { pending = null; });
}
