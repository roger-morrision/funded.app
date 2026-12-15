import assert from 'node:assert/strict';
import {readRichAssets} from '../rich-assets.js';
import {requireDevnetGenerationAdmission,requireDevnetGenerationSourceIdentity} from './devnet-generation-admission.mjs';
import {requireCommunityCustodyPolicy} from './custody-native-community-adapter.mjs';
import {requireSolanaCluster,assertRpcNetwork,SOLANA_GENESIS} from '../solana-network.js';
import {deriveAgencyPolicyV3,agencyDiscriminator} from '../agency-mint-router-v3.js';
import {decodeAgencyRules} from '../agency-rules-v3.js';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { buildCommunityManifest, verifyCommunityProof } from '../community-merkle.js';
import { readProgramDataEvidence, rewardAddresses } from './automatic-reward-chain.mjs';
import { buildCommunityClaimInstruction, buildCommunityInitializeInstruction, buildCommunitySnapshotApprovalInstruction, communityAddresses, supportsProgramRecipients } from './community-claim-chain.mjs';
import { readCommunityReserveStatus } from './community-reserve-status.mjs';
import { captureExactCommunitySnapshot, captureQaCommunitySnapshot } from './community-snapshot.mjs';
import {createCommunitySnapshotArchive} from './community-snapshot-archive.mjs';
import {isDeepStrictEqual} from 'node:util';
import {createCommunityRecipientBank,COMMUNITY_RECIPIENT_BANK_DRAIN} from './community-recipient-bank.mjs';
import {trackProcessOperation} from './process-lifecycle.mjs';
import {requireGenerationFinancialBoundary,generationBoundaryHash} from './devnet-generation-financial-boundary.mjs';

const key = value => new PublicKey(value).toBase58();
const recentReadProgramProofs = new Map();
const inflightReadProgramProofs = new Map();
const pendingPreparations = new WeakMap();
const READ_PROGRAM_PROOF_TTL_MS = 15_000;
const paymentDiscriminator = createHash('sha256').update('account:CommunityPayment').digest().subarray(0, 8);
const u64 = value => {
  if (!/^\d+$/.test(String(value)) || BigInt(value) <= 0n || BigInt(value) > 0xffffffffffffffffn)
    throw new Error('Community allocation must be a positive u64 base-unit amount.');
  return BigInt(value);
};

// Only a real isolated primary can enter this capture path. No connection,
// store mutator, snapshot, eligibility mint or amount comes from an HTTP body.
export async function captureManagedCommunityMigration({generation,store,mint,migrationSignature}){
 const owned=requireDevnetGenerationAdmission(generation),{context,policy,rewardStore}=owned;
 assert(context.custodyBootstrap&&owned.store===store&&context.store===store&&context.rewardStore===rewardStore);
 const {connection,env}=context,{deployment}=policy.generation;
 const {programId,authority,programDataSha256}=deployment;
 const directory=env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR;
 assert(directory&&typeof mint==='string'&&key(mint)===mint,'Pinned migration archive and mint required.');
 const source={kind:'protected-v3-launch',mint};
 const current=async()=>{
  generation.assertStoreBindings({store,rewardStore});
  requireCommunityCustodyPolicy({env,deployment,kind:'community-open-v1'});
  assert.equal(env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR,directory);
  await generation.assertReleaseCurrent();
 };
 await current();
 const managed=await generation.inspectSource({source}),scope=requireDevnetGenerationSourceIdentity(managed);
 assert(scope.generation===generation&&isDeepStrictEqual(scope.source,source));
 const state=await store.read(),launch=state.launches?.[mint],funding=state.communityReserveReceipts?.[mint];
 assert(launch?.signature===managed.native.signature&&launch.creatorWallet===managed.creator
   &&launch.communityReserve?.verified===true&&launch.communityReserve.atomicWithPumpLaunch===true
   &&launch.communityReserve.fundingSignature===managed.native.signature&&funding?.signature===managed.native.signature
   &&funding.creatorWallet===managed.creator,'Exact managed community reserve required.');
 const prior=(await rewardStore.read()).communityDrops?.[mint];
 const assets=prior?null:await readRichAssets(connection,programId);
 const eligibilityMint=prior?.eligibilityMint||String(assets.mint);
 const args={mint,creator:managed.creator,reservedTokens:launch.communityAirdrop.reservedTokens,
  fundingSignature:funding.signature,migrationSignature,snapshotBasis:'pump-migration'};
 const guard={
  async check(record){
   await current();
   if(!record)return;
   assert(record.snapshot.slot>=scope.nativeSlot&&record.snapshot.blockTime>=managed.native.blockTime
    &&record.tokenProgram===managed.native.tokenProgram&&record.eligibilityMint===eligibilityMint
    &&record.snapshotEvidence?.expectedProgramDataSha256===programDataSha256,'Archived migration differs from the current launch.');
   const latest=await store.read();
   assert(isDeepStrictEqual(latest.launches?.[mint],launch)&&isDeepStrictEqual(latest.communityReserveReceipts?.[mint],funding));
   assert.equal(requireDevnetGenerationSourceIdentity(await generation.inspectSource({source})).sourceHash,scope.sourceHash);
   if(assets)assert(isDeepStrictEqual(await readRichAssets(connection,programId),assets),'Primary eligibility configuration changed.');
   await current();
  },
  checkLedger:state=>assert.equal(state.devnetGeneration?.generationIdentityDigest,scope.generationIdentityDigest),
 };
 const service=claimService({connection,store:rewardStore,programId,authority,eligibilityMint,cluster:'devnet',
  expectedCommunityProgramDataSha256:programDataSha256,accountSetup:'app',generation,snapshotArchive:createCommunitySnapshotArchive({directory})},guard);
 const record=await service.prepare(args);
 await guard.check(record);
 return {mint,migrationSignature,drop:record.manifest.drop,root:record.manifest.root,snapshotHash:record.manifest.snapshotHash,
  migrationSlot:record.snapshot.slot,recipients:record.manifest.leaves.length,totalAmount:record.manifest.totalAmount,
  snapshotBasis:'pump-migration',status:'prepared',financialAdmission:false};
}
export function createCommunityClaimService(options){return claimService(options);}
function claimService({ connection, store, programId, authority, eligibilityMint,
  cluster = 'devnet', expectedCommunityProgramDataSha256, accountSetup = 'program',
  captureSnapshot = captureExactCommunitySnapshot, captureQaSnapshot = captureQaCommunitySnapshot,
  qaCutoffMint = '', qaCutoffAuthority = '', reserveReader = readCommunityReserveStatus,
  programEvidence = readProgramDataEvidence,generation,
  snapshotArchive=process.env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR?createCommunitySnapshotArchive({directory:process.env.FUNDED_COMMUNITY_SNAPSHOT_ARCHIVE_DIR}):null },captureGuard=null) {
  requireSolanaCluster(cluster);
  if(cluster==='mainnet-beta'&&!snapshotArchive) throw new Error('Mainnet community eligibility requires a durable original snapshot archive.');
  if(cluster!=='devnet'&&(qaCutoffMint||qaCutoffAuthority)) throw new Error('QA snapshot settings are forbidden outside Devnet.');
  if (!store?.transaction || !store?.read) throw new Error('An atomic persistent reward store is required.');
  if(snapshotArchive&&(!/^[a-f0-9]{64}$/.test(snapshotArchive.identity)||typeof snapshotArchive.save!=='function'||typeof snapshotArchive.read!=='function'))
    throw new Error('An explicit durable snapshot archive adapter is required.');
  const program = new PublicKey(programId), issuer = new PublicKey(authority), eligible = new PublicKey(eligibilityMint);
  const boundary=(mint,action,input={})=>captureGuard&&action==='prepare'?captureGuard.check():requireGenerationFinancialBoundary({generation,store,mint:key(mint),operation:'community',intentId:`community:${key(mint)}:${action}`,intentHash:generationBoundaryHash({mint:key(mint),action,programId:String(program),authority:String(issuer),...input}),phase:'acquire'});
  // The native reserve verifier can itself fail before another RPC in its fan-out settles.
  const nativeRecipientReader = () => new Proxy(connection, {
    get(target, name) {
      const value = Reflect.get(target, name, target);
      if (typeof name === 'string' && name.startsWith('get') && typeof value === 'function')
        return (...args) => trackProcessOperation('community-recipient-rpc', () => value.apply(target, args));
      return value;
    },
  });

  async function assertNetwork(reader=connection) {
    return assertRpcNetwork(reader,cluster);
  }

  async function assertReviewedProgram(allowRecentRead = false, reader=connection) {
    await assertNetwork(reader);
    if (!/^[a-f0-9]{64}$/i.test(String(expectedCommunityProgramDataSha256 || '')))
      throw new Error('Reviewed community program-data hash is not pinned.');
    const cacheKey = `${cluster}:${program.toBase58()}:${expectedCommunityProgramDataSha256}`;
    if (allowRecentRead && programEvidence === readProgramDataEvidence) {
      const recent = recentReadProgramProofs.get(cacheKey);
      if (recent && Date.now() - recent < READ_PROGRAM_PROOF_TTL_MS) return;
      const pending = inflightReadProgramProofs.get(cacheKey);
      if (pending) return pending;
    }
    const verify = async () => {
      const evidence = await programEvidence(reader, program,{cluster});
      if (!evidence.account?.executable || evidence.sha256 !== expectedCommunityProgramDataSha256)
        throw new Error('Current on-chain community program differs from the reviewed build.');
      if (programEvidence === readProgramDataEvidence) recentReadProgramProofs.set(cacheKey, Date.now());
    };
    if (!allowRecentRead || programEvidence !== readProgramDataEvidence) return verify();
    const pending = verify().finally(() => inflightReadProgramProofs.delete(cacheKey));
    inflightReadProgramProofs.set(cacheKey, pending);
    return pending;
  }

  async function readReserve(row, openingSignature = null, reader=connection) {
    return reserveReader({ connection:reader, programId:program, authority:issuer, fundingAuthority:row.creator,
      mint:row.mint, reservedTokens:row.reservedTokens, fundingSignature:row.fundingSignature,
      expectedEligibilityMint:new PublicKey(row.eligibilityMint), dropOpeningSignature:openingSignature });
  }

  const archiveContext=row=>({cluster,genesisHash:row.genesisHash||SOLANA_GENESIS[cluster],commitment:'finalized',programId:row.programId,
    authority:row.authority,launchMint:row.mint,eligibilityMint:row.eligibilityMint,migrationSignature:row.migrationSignature,
    creator:row.creator,fundingSignature:row.fundingSignature,snapshotBasis:row.snapshotBasis,automaticDeliveryVersion:row.automaticDeliveryVersion,
    expectedProgramDataSha256:row.snapshotEvidence?.expectedProgramDataSha256||expectedCommunityProgramDataSha256,
    reservedBaseUnits:row.reservedBaseUnits,manifestRoot:row.manifest?.root,snapshotHash:row.manifest?.snapshotHash,
    claimWindowSeconds:row.manifest?.claimWindowSeconds,expiresAt:row.manifest?.expiresAt});
  // Archive rollout cannot reconstruct a historical raw bank. Expired Devnet
  // records may expose only their status and original finalized receipts.
  const expiredLegacy=record=>cluster==='devnet'&&(record?.cluster||'devnet')==='devnet'
    &&record&&!Object.hasOwn(record,'snapshotEvidence')
    &&Number.isSafeInteger(record.manifest?.claimWindowSeconds)&&record.manifest.claimWindowSeconds>0
    &&Number.isSafeInteger(record.snapshot?.blockTime)&&record.snapshot.blockTime>0
    &&Number.isSafeInteger(record.manifest?.expiresAt)&&record.manifest.expiresAt>0
    &&record.manifest.expiresAt===record.snapshot.blockTime+record.manifest.claimWindowSeconds
    &&Math.floor(Date.now()/1000)>=record.manifest.expiresAt;
  async function verifyArchive(record){
    if(!record)return record;
    if(Object.hasOwn(record,'snapshotEvidence')){
      if(!snapshotArchive)throw new Error('Saved snapshot requires its archive verifier; no current-balance fallback.');
      if(record.snapshotBasis!=='pump-migration'||record.automaticDeliveryVersion!==2)throw new Error('Saved archive migration mode differs.');
      await snapshotArchive.read(record.snapshotEvidence,{context:archiveContext(record),snapshot:record.snapshot});
      const {vault}=rewardAddresses({programId:record.programId,authority:record.authority,mint:record.mint});
      const {drop}=communityAddresses({programId:record.programId,authority:record.authority,mint:record.mint});
      const rebuilt=buildCommunityManifest({drop:String(drop),launchMint:record.mint,eligibilityMint:record.eligibilityMint,
        migrationSignature:record.migrationSignature,migrationSlot:record.snapshot.slot,migrationBlockTime:record.snapshot.blockTime,
        snapshot:record.snapshot,amountBaseUnits:record.reservedBaseUnits,excludedWallets:[record.authority,String(vault),String(drop)]});
      const {claimWindowSeconds,expiresAt,...published}=record.manifest;
      if(!isDeepStrictEqual(published,rebuilt)||!Number.isSafeInteger(claimWindowSeconds)||claimWindowSeconds<=0
        ||expiresAt!==record.snapshot.blockTime+claimWindowSeconds)throw new Error('Community manifest differs from its raw archive or frozen deadline.');
    }else if(snapshotArchive&&!expiredLegacy(record))throw new Error('Existing snapshot lacks its original raw bank archive; it cannot be recaptured from current balances.');
    return record;
  }
  async function prepared(mint) {
    const records = (await store.read()).communityDrops || {};
    const record=records[key(mint)] || null;
    if(record&&(record.cluster||'devnet')!==cluster)throw new Error('Community manifest network differs from the selected network.');
    return verifyArchive(record);
  }

  async function prepareFresh({ mint, creator, reservedTokens, fundingSignature, migrationSignature,
    snapshotBasis = 'pump-migration' }) {
    const scope={creator,reservedTokens,fundingSignature,migrationSignature,snapshotBasis};await boundary(mint,'prepare',scope);
    const genesisHash=await assertNetwork();
    const launchMint = new PublicKey(mint), creatorAddress = key(creator);
    if (!['pump-migration', 'devnet-qa-cutoff'].includes(snapshotBasis))
      throw new Error('Unsupported community snapshot basis.');
    if(snapshotArchive&&snapshotBasis!=='pump-migration')throw new Error('A QA cutoff cannot qualify as an archived genuine migration.');
    if (snapshotBasis === 'devnet-qa-cutoff') {
      if(cluster!=='devnet')throw new Error('QA snapshots are forbidden outside Devnet.');
      const allowed = String(qaCutoffMint || '').split(',').map(value => value.trim()).filter(Boolean);
      if (!qaCutoffAuthority || !allowed.length || allowed.length > 8
        || allowed.some(value => key(value) !== value)
        || !allowed.includes(launchMint.toBase58()))
        throw new Error('Devnet QA cutoff is not configured for this exact launch mint.');
    }
    if (!Number.isSafeInteger(reservedTokens) || reservedTokens <= 0 || reservedTokens > 500_000_000
      || !fundingSignature || !migrationSignature) throw new Error('Verified launch reserve and migration identities are required.');
    const base = { mint:launchMint.toBase58(), creator:creatorAddress, reservedTokens, fundingSignature, migrationSignature,
      eligibilityMint:eligible.toBase58() };
    const { drop } = communityAddresses({ programId:program, authority:issuer, mint:launchMint });
    const { vault } = rewardAddresses({ programId:program, authority:issuer, mint:launchMint });
    const readWindow=async()=>{
      const policyAccount=await connection.getAccountInfo(deriveAgencyPolicyV3(program,launchMint).address,'finalized');
      if(!policyAccount)return 90*86400;
      const bytes=Buffer.from(policyAccount.data||[]);
      if(!policyAccount.owner.equals(program)||policyAccount.executable||![383,423,663].includes(bytes.length)
        ||!bytes.subarray(0,8).equals(agencyDiscriminator('MintAgencyPolicyV3'))
        ||!bytes.subarray(8,40).equals(launchMint.toBuffer()))throw new Error('Community launch settings are not verified.');
      return decodeAgencyRules(bytes,bytes.length===663?623:383).communityWindowSeconds;
    };
    // Start the immutable exact-slot capture before unrelated readiness RPCs
    // advance its base bank. All original readiness checks still finish before
    // constructing or publishing any manifest or raw archive.
    let mintInfo,amount,claimWindowSeconds,captureInvoked=false,capturedRecord=null,archivePointer=null;
    const readiness=Promise.resolve().then(async()=>{
      mintInfo=await connection.getAccountInfo(launchMint,'finalized');
      if(!mintInfo||(!mintInfo.owner.equals(TOKEN_PROGRAM_ID)&&!mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID))
        ||mintInfo.data.length<45||mintInfo.data[44]>9)throw new Error('Launch mint is not a finalized supported SPL mint.');
      amount=u64(BigInt(reservedTokens)*10n**BigInt(mintInfo.data[44]));
      const reserve=await readReserve(base);
      if(reserve.status!=='funded'||reserve.verified!==true)
        throw new Error('Launch reserve lacks a verified finalized funding receipt and full vault balance.');
      claimWindowSeconds=await readWindow();
    });
    const makeRecord=snapshot=>{
      const manifest=buildCommunityManifest({drop:String(drop),launchMint:String(launchMint),eligibilityMint:String(eligible),migrationSignature,
        migrationSlot:snapshot.slot,migrationBlockTime:snapshot.blockTime,snapshot,amountBaseUnits:String(amount),excludedWallets:[String(issuer),String(vault),String(drop)]});
      manifest.claimWindowSeconds=claimWindowSeconds;manifest.expiresAt=snapshot.blockTime+claimWindowSeconds;
      return {...base,cluster,snapshotBasis,...(snapshotBasis==='pump-migration'?{automaticDeliveryVersion:2}:{}),eligibilityMint:String(eligible),
        programId:String(program),authority:String(issuer),tokenProgram:mintInfo.owner.toBase58(),reservedBaseUnits:String(amount),snapshot,manifest,
        openingSignature:null,preparedAt:new Date().toISOString()};
    };
    const capture=(async()=>snapshotBasis==='devnet-qa-cutoff'
      ?captureQaSnapshot({connection,mint:eligible,launchMint,migrationSignature,qaAuthority:qaCutoffAuthority})
      :captureSnapshot({connection,mint:eligible,launchMint,migrationSignature,...(snapshotArchive?{onEvidence:async(evidence,capturedSnapshot)=>{
        if(captureInvoked)throw new Error('Duplicate capture evidence.');captureInvoked=true;
        if(!evidence||!capturedSnapshot)throw new Error('Complete raw capture evidence was not retained.');
        await readiness;
        capturedRecord=makeRecord(structuredClone(capturedSnapshot));capturedRecord.genesisHash=genesisHash;
        archivePointer=await snapshotArchive.save({context:archiveContext(capturedRecord),evidence,snapshot:capturedRecord.snapshot});
      }}:{})}))();
    let snapshot;
    try {
      [snapshot]=await Promise.all([capture,readiness]);
    } catch(error) {
      // Keep the shared preparation job owned until all its read-only work
      // drains. A failed readiness check must not release a still-running bank
      // capture, nor can a later capture error replace the original failure.
      await Promise.allSettled([capture,readiness]);
      throw error;
    }
    const record=snapshotArchive?capturedRecord:makeRecord(snapshot);
    if(snapshotArchive){
      if(!record||!archivePointer)throw new Error('Complete raw capture evidence was not retained.');
      if(!isDeepStrictEqual(record.snapshot,snapshot))throw new Error('Returned snapshot differs from durably captured evidence.');
      record.snapshotEvidence=archivePointer;
    }
    const manifest=record.manifest;
    if(captureGuard)await captureGuard.check(record);
    else await boundary(mint,'prepare',scope);
    const saved=await store.transaction(state => {
      captureGuard?.checkLedger(state);
      state.communityDrops ||= {};
      const prior = state.communityDrops[record.mint];
      if (prior) {
        if ((prior.cluster||'devnet')!==cluster || (prior.snapshotBasis || 'pump-migration') !== snapshotBasis
          || prior.creator !== record.creator || prior.fundingSignature !== record.fundingSignature
          || prior.migrationSignature !== migrationSignature || prior.eligibilityMint !== record.eligibilityMint
          || prior.programId !== record.programId || prior.authority !== record.authority
          || prior.manifest.root !== manifest.root || prior.manifest.snapshotHash !== manifest.snapshotHash
          || prior.reservedBaseUnits !== record.reservedBaseUnits)
          throw new Error('Community manifest for this mint is immutable and conflicts with a new snapshot.');
        return structuredClone(prior);
      }
      state.communityDrops[record.mint] = record;
      return structuredClone(record);
    });
    return verifyArchive(saved);
  }

  async function prepare(input) {
    await assertNetwork();
    const args={mint:key(input.mint),creator:key(input.creator),reservedTokens:input.reservedTokens,
      fundingSignature:input.fundingSignature,migrationSignature:input.migrationSignature,
      snapshotBasis:input.snapshotBasis||'pump-migration'};
    if(!['pump-migration','devnet-qa-cutoff'].includes(args.snapshotBasis))throw new Error('Unsupported community snapshot basis.');
    if(!Number.isSafeInteger(args.reservedTokens)||args.reservedTokens<=0||args.reservedTokens>500_000_000
      ||!args.fundingSignature||!args.migrationSignature)throw new Error('Verified launch reserve and migration identities are required.');
    if(args.snapshotBasis==='devnet-qa-cutoff'){
      if(cluster!=='devnet')throw new Error('QA snapshots are forbidden outside Devnet.');
      const allowed=String(qaCutoffMint||'').split(',').map(value=>value.trim()).filter(Boolean);
      if(!qaCutoffAuthority||!allowed.length||allowed.length>8||allowed.some(value=>key(value)!==value)||!allowed.includes(args.mint))
        throw new Error('Devnet QA cutoff is not configured for this exact launch mint.');
    }
    const prior=await prepared(args.mint);
    if(prior){
      if(prior.creator!==args.creator||prior.reservedTokens!==args.reservedTokens||prior.fundingSignature!==args.fundingSignature
        ||prior.migrationSignature!==args.migrationSignature||(prior.snapshotBasis||'pump-migration')!==args.snapshotBasis
        ||prior.programId!==program.toBase58()||prior.authority!==issuer.toBase58()
        ||prior.eligibilityMint!==prior.manifest?.eligibilityMint)
        throw new Error('Community manifest for this mint is immutable and conflicts with new preparation inputs.');
      return structuredClone(prior);
    }
    await boundary(args.mint,'prepare',args);
    // Factories are recreated per HTTP request. Share only the in-flight exact
    // intent for this persistent store and verified program configuration.
    let jobs=pendingPreparations.get(store);if(!jobs){jobs=new Map();pendingPreparations.set(store,jobs);}
    const scope=JSON.stringify([program.toBase58(),issuer.toBase58(),eligible.toBase58(),expectedCommunityProgramDataSha256,
      qaCutoffMint,qaCutoffAuthority,args.mint,snapshotArchive?.identity||'no-archive',Boolean(captureGuard)]),identity=JSON.stringify(args),existing=jobs.get(scope);
    if(existing){
      if(existing.identity!==identity)throw new Error('An immutable community preparation with different inputs is already in progress.');
      return structuredClone(await existing.promise);
    }
    const job={identity,promise:prepareFresh(args)};jobs.set(scope,job);
    try{return structuredClone(await job.promise);}finally{if(jobs.get(scope)===job)jobs.delete(scope);}
  }

  async function openingInstruction(mint) {
    await boundary(mint,'open');
    await assertReviewedProgram();
    const record = await prepared(mint);
    if(expiredLegacy(record))throw new Error('Expired legacy community manifests allow receipt reconciliation only.');
    if (!record || record.openingSignature) throw new Error('Prepared, unopened community manifest is required.');
    const reserve = await readReserve(record);
    if (reserve.status !== 'funded' || reserve.verified !== true)
      throw new Error('Community reserve funding is no longer verified.');
    const tokenAccount = getAssociatedTokenAddressSync(new PublicKey(record.mint),
      rewardAddresses({ programId:program, authority:issuer, mint:record.mint }).vault, true,
      new PublicKey(record.tokenProgram));
    const source = await connection.getTokenAccountBalance(tokenAccount, 'finalized');
    return buildCommunityInitializeInstruction({ programId:program, authority:issuer,
      creator:record.creator, mint:record.mint, eligibilityMint:record.eligibilityMint, tokenProgram:record.tokenProgram,
      manifest:record.manifest, sourceVaultBalance:source.value.amount, accountSetup });
  }

  async function approvalInstruction({ mint, appOwner }) {
    await boundary(mint,'approve',{appOwner:key(appOwner)});
    await assertReviewedProgram();
    const record = await prepared(mint);
    if(expiredLegacy(record))throw new Error('Expired legacy community manifests allow receipt reconciliation only.');
    if (!record) throw new Error('A verified immutable community manifest must be prepared before approval.');
    const evidence = await programEvidence(connection, program,{cluster});
    const programData = evidence.programData;
    const ownerBytes = Buffer.from(programData?.data || []);
    if (!evidence.programDataAddress || ownerBytes.length < 45 || ownerBytes[12] !== 1
      || !new PublicKey(ownerBytes.subarray(13, 45)).equals(new PublicKey(appOwner)))
      throw new Error('Snapshot approval must be signed by the current program upgrade owner.');
    return buildCommunitySnapshotApprovalInstruction({programId:program,appOwner,
      programData:evidence.programDataAddress,authority:issuer,creator:record.creator,mint:record.mint,
      eligibilityMint:record.eligibilityMint,manifest:record.manifest});
  }

  async function recordOpening({ mint, signature }) {
    await assertReviewedProgram();
    const record = await prepared(mint);
    if (!record || !signature) throw new Error('Prepared manifest and finalized opening signature are required.');
    if (record.openingSignature && record.openingSignature !== signature)
      throw new Error('CommunityDrop opening signature is immutable.');
    const verified = await readReserve(record, signature);
    if (!verified.verified || !['drop-active', 'drop-closed'].includes(verified.status)
      || verified.merkleRoot !== record.manifest.root || verified.snapshotHash !== record.manifest.snapshotHash
      || verified.migrationSlot !== record.snapshot.slot || verified.totalBaseUnits !== record.reservedBaseUnits
      || verified.drop !== record.manifest.drop) throw new Error('Opening receipt and on-chain drop differ from the immutable exact-slot manifest.');
    return store.transaction(state => {
      const current = state.communityDrops?.[record.mint];
      if (!current || current.manifest.root !== record.manifest.root || current.manifest.snapshotHash !== record.manifest.snapshotHash
        || current.openingSignature && current.openingSignature !== signature)
        throw new Error('Stored community manifest changed before opening receipt could be recorded.');
      current.openingSignature ||= signature;
      current.openedAt ||= new Date().toISOString();
      return { mint:record.mint, drop:verified.drop, signature, status:verified.status, verified:true };
    });
  }

  function recipientResult({record,recipient,leaf,payment,paid,verified,forAutomaticDelivery}) {
    if (!verified.verified || !['drop-active', 'drop-closed'].includes(verified.status)
      || verified.merkleRoot !== record.manifest.root || verified.snapshotHash !== record.manifest.snapshotHash
      || verified.migrationSlot !== record.snapshot.slot) return { status:'unavailable', reason:'CommunityDrop no longer matches its verified manifest.' };
    if (!leaf) return { status:'ineligible', drop:record.manifest.drop, recipient };
    if (paid) {
      const bytes = Buffer.from(paid.data || []);
      if (!paid.owner.equals(program) || bytes.length < 92 || !bytes.subarray(0, 8).equals(paymentDiscriminator)
        || !new PublicKey(bytes.subarray(8, 40)).equals(new PublicKey(record.manifest.drop))
        || !new PublicKey(bytes.subarray(40, 72)).equals(new PublicKey(recipient))
        || String(bytes.readBigUInt64LE(72)) !== leaf.amount || bytes.readUInt32LE(80) !== leaf.index)
        throw new Error('Community payment account conflicts with the published proof.');
      return { status:'claimed', drop:record.manifest.drop, recipient, amount:leaf.amount, payment:payment.toBase58() };
    }
    if (expiredLegacy(record) || verified.status === 'drop-closed' || verified.expiresAt && Math.floor(Date.now() / 1000) >= verified.expiresAt)
      return { status:'expired', drop:record.manifest.drop, recipient };
    // Historical distributions and manual claims retain their signing rules.
    // In new migration distributions the platform signs for delivery to the owner's ATA.
    if (!PublicKey.isOnCurve(new PublicKey(recipient).toBytes()) && !(forAutomaticDelivery && supportsProgramRecipients(record)))
      return { status:'unavailable', drop:record.manifest.drop, recipient, amount:leaf.amount,
        reasonCode:'program-address-allocation',
        reason:'This allocation belongs to a program address and cannot be claimed by a connected wallet.' };
    return { status:'claimable', drop:record.manifest.drop, mint:record.mint, recipient,
      amount:leaf.amount, index:leaf.index, proof:[...leaf.proof], root:record.manifest.root,
      snapshotHash:record.manifest.snapshotHash, expiresAt:verified.expiresAt || null };
  }

  async function automaticRecipientProofWave({record:expected,leaves}) {
    if(!Array.isArray(leaves)||leaves.length<1||leaves.length>4
      ||new Set(leaves.map(leaf=>leaf.recipient)).size!==leaves.length)throw Error('A bounded community recipient wave requires one to four unique leaves.');
    const record=await prepared(expected?.mint);
    const fields=['mint','programId','authority','creator','eligibilityMint','tokenProgram','snapshotBasis','automaticDeliveryVersion',
      'fundingSignature','migrationSignature','reservedBaseUnits','reservedTokens','openingSignature','manifest','snapshot'];
    if(!record?.openingSignature||record.snapshotBasis!=='pump-migration'
      ||record.programId!==String(program)||record.authority!==String(issuer)
      ||!isDeepStrictEqual(fields.map(field=>record[field]),fields.map(field=>expected?.[field])))
      throw Error('Community wave does not match its verified immutable record.');
    for(const leaf of leaves){
      const saved=record.manifest.leaves.find(row=>row.recipient===leaf.recipient);
      if(!saved||!isDeepStrictEqual(saved,leaf)||!verifyCommunityProof({drop:record.manifest.drop,recipient:leaf.recipient,
        amount:leaf.amount,index:leaf.index,proof:leaf.proof,root:record.manifest.root}))throw Error('Community wave leaf failed local verification.');
    }
    const reader=await createCommunityRecipientBank({connection,programId:program,authority:issuer,record,recipients:leaves.map(leaf=>leaf.recipient)});
    const payments=leaves.map(leaf=>communityAddresses({programId:program,authority:issuer,mint:record.mint,recipient:leaf.recipient}).payment);
    const reads=[assertReviewedProgram(false,reader),readReserve(record,record.openingSignature,reader),
      ...payments.map(payment=>reader.getAccountInfo(payment,'finalized'))];
    let verified,paid;
    try{[,verified,...paid]=await Promise.all(reads);}catch(error){
      await Promise.allSettled(reads);await reader[COMMUNITY_RECIPIENT_BANK_DRAIN]();throw error;
    }
    // Validate every payment before exposing any authorized result. The reader
    // and all mutable common evidence are discarded at the end of this wave.
    return new Map(leaves.map((leaf,index)=>[leaf.recipient,recipientResult({record,recipient:leaf.recipient,leaf,
      payment:payments[index],paid:paid[index],verified,forAutomaticDelivery:true})]));
  }

  async function recipientProof({ mint, wallet, allowRecentProgramProof = true, forAutomaticDelivery = false }) {
    const record = await prepared(mint);
    if (!record?.openingSignature) {
      await assertReviewedProgram(allowRecentProgramProof,nativeRecipientReader());
      return { status:'unavailable', reason:'No verified CommunityDrop opening receipt.' };
    }
    const recipient = key(wallet);
    const leaf = record.manifest.leaves.find(row => row.recipient === recipient);
    if (leaf && !verifyCommunityProof({ drop:record.manifest.drop, recipient, amount:leaf.amount,
      index:leaf.index, proof:leaf.proof, root:record.manifest.root }))
      throw new Error('Stored community proof failed local verification.');
    const payment = leaf ? communityAddresses({ programId:program, authority:issuer, mint:record.mint, recipient }).payment : null;
    const bank=forAutomaticDelivery&&leaf?await createCommunityRecipientBank({connection,programId:program,authority:issuer,record,recipient}):null;
    const reader=bank??nativeRecipientReader();
    // Locally validate the immutable record/leaf first. These independent fresh
    // inputs may share RPC batches, but every verifier must finish before any
    // claimable or already-paid result can authorize delivery/reconciliation.
    const reads = [
      trackProcessOperation('community-recipient-program', () => assertReviewedProgram(allowRecentProgramProof,reader)),
      trackProcessOperation('community-recipient-reserve', () => readReserve(record, record.openingSignature,reader)),
      payment ? trackProcessOperation('community-recipient-payment', () => reader.getAccountInfo(payment,'finalized')) : null,
    ];
    let verified,paid;
    try { [,verified,paid] = await Promise.all(reads); }
    finally {
      if (bank) {
        await Promise.allSettled(reads);
        await bank[COMMUNITY_RECIPIENT_BANK_DRAIN]();
      }
    }
    return recipientResult({record,recipient,leaf,payment,paid,verified,forAutomaticDelivery});
  }

  async function claimInstruction({ mint, wallet }) {
    await boundary(mint,'claim',{wallet:key(wallet)});
    const proof = await recipientProof({ mint, wallet, allowRecentProgramProof:false });
    if (proof.status !== 'claimable') throw new Error(proof.reason || 'No verified unclaimed community allocation exists for this wallet.');
    const record = await prepared(mint);
    return buildCommunityClaimInstruction({ programId:program, authority:issuer, mint:record.mint,
      tokenProgram:record.tokenProgram, manifest:record.manifest, recipient:wallet, payer:wallet });
  }

  return { prepare, prepared, approvalInstruction, openingInstruction, recordOpening, recipientProof, automaticRecipientProofWave, claimInstruction };
}
