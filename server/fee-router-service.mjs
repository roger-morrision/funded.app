import{getQaSourceAdmission,requireQaSourceRoleBeforePreparation}from'./devnet-qa-source-admission.mjs';
import{QA_SOURCE_MINT}from'./devnet-qa-source-fence.mjs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import bs58 from 'bs58';
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import {sendJournaledCollection as sendTransaction} from './collection-transaction.mjs';
import {SharedRpcConnection as RpcConnection} from './rpc-connection.mjs';
import { OnlinePumpSdk as PumpSdk } from '@pump-fun/pump-sdk';
import { deriveMintRouterV3 } from '../mint-router-v3.js';
import { verifyV3LaunchRouterReadiness as verifyV3Readiness } from './v3-launch-readiness.mjs';
import { loadFinalizedV3PumpCollection as loadV3Collection } from './v3-finalized-collection.mjs';
import { buildMintCreatorFeeCollectionInstructions as buildMintInstructions } from './pump-fee-collection.mjs';
import { LAUNCH_TIER_USD } from '../launch-tier-quote.js';
import { readServiceFees } from './service-fees.mjs';
import {assertRpcNetwork} from '../solana-network.js';
import { createRemoteSigner } from './remote-signer.mjs';
import {recordedV3Collections} from './v3-settlement-status.mjs';
import {qaAncillaryBudget,assertQaAncillaryScope,quoteQaAncillaryMaximum,reserveQaAncillaryAttempt,assertQaAncillaryHeld,bindQaAncillarySigned,reconcileQaAncillaryAttempt} from './community-qa-ancillary-budget.mjs';
import { sendFinalizedSolPayout as sendFinalizedReferral, reconcileFinalizedSolPayout as reconcileFinalizedReferral, solToLamports } from './referral-sol-transfer.mjs';
import assert from 'node:assert/strict';
import {validateDevnetGenerationCustodyAPISelection,assertDevnetGenerationEffectiveConfig} from './devnet-generation-policy.mjs';
import {requireDevnetGenerationAdmission} from './devnet-generation-admission.mjs';
import {requirePostgresStoreIdentity,requirePostgresStoreIsolation} from './postgres-store.mjs';

// One service per API instance. Inject RPC/signing dependencies for isolated tests.
export function createFeeRouterService({
  store, solanaCluster, solanaRpcUrl, fundedTokenMint, devnetTestMode, generation,
  env = process.env, Connection = RpcConnection, OnlinePumpSdk = PumpSdk,
  sendAndConfirmTransaction = sendTransaction, sendFinalizedSolPayout = sendFinalizedReferral,
  reconcileFinalizedSolPayout = reconcileFinalizedReferral,
  buildMintCreatorFeeCollectionInstructions = buildMintInstructions,
  verifyV3LaunchRouterReadiness = verifyV3Readiness,
  loadFinalizedV3PumpCollection = loadV3Collection,
}) {
  if(validateDevnetGenerationCustodyAPISelection(env)){
    const actual=requireDevnetGenerationAdmission(generation);
    assert(!actual.context.custodyBootstrap&&!actual.context.residentBootstrap&&!actual.context.priceBootstrap,'Actual app generation required for public fee configuration.');
    assert(requirePostgresStoreIdentity(store)===requirePostgresStoreIdentity(actual.store)&&requirePostgresStoreIsolation(store).component==='app','Actual isolated app reader required for public fee configuration.');
    generation.assertStoreBindings({store});assertDevnetGenerationEffectiveConfig(actual.policy,env);assert.equal(solanaCluster,'devnet');
    const unavailable=()=>{throw Object.assign(new Error('This operation requires its owned custody producer.'),{status:503,code:'DEVNET_GENERATION_ADAPTER_UNSUPPORTED'});};
    return Object.freeze({keeperKeypair:()=>null,referralPayoutKeypair:()=>null,routerAuthorityKeypair:()=>null,v3AuthorityKeypair:()=>null,
      v3RouterConfig,launchPolicyConfig:async()=>{await generation.assertReleaseCurrent();return launchPolicyConfig();},
      executeSolPayout:unavailable,reconcileSolPayout:unavailable,collectPumpCreatorFees:unavailable});
  }
  // With FUNDED_SIGNER_URL the keys live only in the internal signer service;
  // these getters then return public-key handles that sign through it.
  const remote = solanaCluster === 'devnet' ? createRemoteSigner({ env }) : null;
  function keeperKeypair() {
    if(solanaCluster!=='devnet')return null;
    if(remote)return remote.handle('keeper');
    const filePath = String(env.SOLANA_KEEPER_KEYPAIR_PATH || '').trim();
    if (filePath) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(resolve(filePath), 'utf8'))));
    const encoded = String(env.SOLANA_KEEPER_SECRET_KEY || '').trim();
    if (!encoded) return null;
    return Keypair.fromSecretKey(bs58.decode(encoded));
  }
  function referralPayoutKeypair() {
    if(solanaCluster!=='devnet')return null;
    if(remote){const handle=remote.handle('referral');return handle?uniquePayoutKeypair(handle):null;}
    const filePath = String(env.SOLANA_REFERRAL_PAYOUT_KEYPAIR_PATH || '').trim();
    if (filePath) return uniquePayoutKeypair(Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(resolve(filePath), 'utf8')))));
    const encoded = String(env.SOLANA_REFERRAL_PAYOUT_SECRET_KEY || '').trim();
    return encoded ? uniquePayoutKeypair(Keypair.fromSecretKey(bs58.decode(encoded))) : null;
  }
  function uniquePayoutKeypair(payer) {
    const keeper = keeperKeypair(), authority = routerAuthorityKeypair();
    const recipientWallets = [env.FUNDED_PUMP_REVENUE_WALLET, env.FUNDED_TRADE_FEE_OWNER || env.VITE_FUNDED_TRADE_FEE_OWNER].filter(Boolean);
    if ((keeper && payer.publicKey.equals(keeper.publicKey)) || (authority && payer.publicKey.equals(authority.publicKey))
      || recipientWallets.some(address => payer.publicKey.equals(new PublicKey(address)))) return null;
    return payer;
  }
  function routerAuthorityKeypair() {
    if(solanaCluster!=='devnet')return null;
    if(remote)return remote.handle('legacyAuthority')||remote.handle('authority');
    const filePath = String(env.FUNDED_ROUTER_AUTHORITY_KEYPAIR_PATH || '').trim();
    if (filePath) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(resolve(filePath), 'utf8'))));
    const encoded = String(env.FUNDED_ROUTER_AUTHORITY_SECRET_KEY || '').trim();
    if (!encoded) return null;
    return Keypair.fromSecretKey(bs58.decode(encoded));
  }
  function v3AuthorityKeypair() {
    if(solanaCluster!=='devnet')return null;
    if(remote)return remote.handle('authority');
    const filePath = String(env.FUNDED_V3_ROUTER_AUTHORITY_KEYPAIR_PATH || '').trim();
    if (filePath) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(resolve(filePath), 'utf8'))));
    const encoded = String(env.FUNDED_V3_ROUTER_AUTHORITY_SECRET_KEY || '').trim();
    return encoded ? Keypair.fromSecretKey(bs58.decode(encoded)) : null;
  }
  function v3RouterConfig() {
    const programId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
    try { return programId ? { programId: new PublicKey(programId) } : null; }
    catch { return null; }
  }
  async function launchPolicyConfig() {
    const serviceFees = await readServiceFees(store);
    return {
      cluster: solanaCluster,
      feeRouterProgramId: v3RouterConfig()?.programId.toBase58() || null,
      feeRouterScope: 'per-mint-v3',
      fundedMint: fundedTokenMint || null,
      burnAmounts: { boost: Number(env.VITE_FUNDED_BOOST_BURN_AMOUNT || 25_000) },
      burnUsdTargets: {pro:serviceFees.policy.proUsd,premier:serviceFees.policy.premierUsd},
      serviceFees,
      burnPricing: 'verified-pool-spot',
    };
  }

  async function executeSolPayout({ recipientWallet, amountSol, onSigned }) {
    const ledger = env.FUNDED_APP_TRADE_REFERRALS_ENABLED === 'true' || typeof store?.read !== 'function' ? null : await store.read();
    if (env.FUNDED_APP_TRADE_REFERRALS_ENABLED === 'true' || Object.keys(ledger?.appTradeReferralReceipts || {}).length
      || Object.keys(ledger?.appTradeReferralPayments || {}).length
      || Object.values(ledger?.appTradeReferralQuotes || {}).some(quote => quote.upline?.length))
      throw new Error('The referral payout wallet is reserved for app trading-fee commissions; use V3 creator-fee claims.');
    const payer = referralPayoutKeypair();
    if (!payer || (env.SOLANA_REFERRAL_PAYOUT_CONFIGURED !== 'true' && !devnetTestMode)) throw new Error('Dedicated referral payout wallet is not configured.');
    const recipient = new PublicKey(recipientWallet);
    const lamports = solToLamports(amountSol);
    const connection = new Connection(solanaRpcUrl, 'confirmed');
    await assertRpcNetwork(connection,solanaCluster);
    const proof = await sendFinalizedSolPayout({ connection, payer, recipient, lamports, onSigned });
    return { ...proof, amountSol: Number(amountSol), cluster: solanaCluster };
  }
  async function reconcileSolPayout({ recipientWallet, amountSol, signature, from }) {
    const payer = from ? new PublicKey(from) : referralPayoutKeypair()?.publicKey;
    if (!payer) throw new Error('Original referral payout wallet is unavailable for reconciliation.');
    const recipient = new PublicKey(recipientWallet);
    const lamports = solToLamports(amountSol);
    const connection = new Connection(solanaRpcUrl, 'confirmed');
    await assertRpcNetwork(connection,solanaCluster);
    const proof = await reconcileFinalizedSolPayout({ connection, payer, recipient, lamports, signature });
    return { ...proof, amountSol: Number(amountSol), cluster: solanaCluster };
  }
  async function collectPumpCreatorFees({ requestedMint, onSigned, beforeSign, beforeSend }) {
    const mintKey = new PublicKey(String(requestedMint || ''));
    const qa=qaAncillaryBudget(await store.read(),String(mintKey));
    let keeper = qa?{publicKey:new PublicKey(qa.configuration.keeper)}:keeperKeypair();
    if(String(mintKey)===QA_SOURCE_MINT)requireQaSourceRoleBeforePreparation(getQaSourceAdmission({env}),{mint:String(mintKey),kind:'collection',payer:keeper?String(keeper.publicKey):null});
    if (!keeper || (env.SOLANA_KEEPER_CONFIGURED !== 'true' && !devnetTestMode))
      throw new Error('Keeper configuration is required.');
    const connection = new Connection(solanaRpcUrl, 'confirmed');
    await assertRpcNetwork(connection,solanaCluster);
    const launch = await store.readLaunch(mintKey.toBase58());
    if (!launch?.onchainVerified || launch.cluster !== solanaCluster) throw new Error('A verified launch for this mint is required before collection.');
    if (launch.pumpFeeRoute?.scope !== 'per-mint-v3')
      throw new Error('New fee collection requires a verified V3 mint router.');
    const v3ProgramId = String(env.FUNDED_V3_FEE_ROUTER_PROGRAM_ID || '').trim();
    if (env.FUNDED_V3_COLLECTION_ENABLED !== 'true' || !v3ProgramId
      || launch.pumpFeeRoute.programId !== v3ProgramId
      || !launch.pumpFeeRoute.protocolSplit) {
      throw new Error('V3 collection is not activated for this immutable launch policy.');
    }
    let v3Authority;
    try { v3Authority = qa?{publicKey:new PublicKey(qa.configuration.authority)}:v3AuthorityKeypair(); } catch {}
    if (!v3Authority || v3Authority.publicKey.toBase58() !== launch.pumpFeeRoute.initialAuthority
      || v3Authority.publicKey.equals(keeper.publicKey)) {
      throw new Error('A separate signer matching the V3 settlement authority is required before collection.');
    }
    const router = deriveMintRouterV3(v3ProgramId, mintKey);
    const main = await store.read();
    const audited=recordedV3Collections(main,solanaCluster);
    if (Object.entries(main.collections || {}).some(([signature,row]) => row?.mint === mintKey.toBase58()
      && row.scope === 'per-mint-v3' && (row.cluster!==solanaCluster||Object.hasOwn(audited,signature))
      && main.v3Settlements?.[row.signature]?.status !== 'finalized')) {
      throw new Error('A prior V3 collection needs finalized settlement before another collection.');
    }
    const readiness = await verifyV3LaunchRouterReadiness({ connection, programId:v3ProgramId,cluster:solanaCluster,
      expectedProgramDataSha256:env.FUNDED_V3_PROGRAM_DATA_SHA256,
      mint:mintKey, creatorWallet:launch.creatorWallet,
      initialAuthority:launch.pumpFeeRoute.initialAuthority, split:launch.pumpFeeRoute.protocolSplit });
    if (!readiness.ready || readiness.configuredRouter !== router.address.toBase58()) {
      const error=new Error(`V3 collection program and mint policy are not verified: ${readiness.error || 'router mismatch'}.`);
      // This check precedes transaction construction, signing and broadcasting.
      if(readiness.status===503)Object.assign(error,{code:'V3_COLLECTION_PREFLIGHT_UNAVAILABLE',transactionSubmitted:false});
      throw error;
    }
    const online = new OnlinePumpSdk(connection);
    const curve = await online.fetchBondingCurve(mintKey);
    if (!curve?.creator?.equals(router.address) || launch.creator !== router.address.toBase58()) throw new Error('The on-chain Pump fee owner does not match this launch router.');
    const beforeLamports = await connection.getBalance(router.address, 'confirmed');
    const instructions = (await buildMintCreatorFeeCollectionInstructions({
      connection, router:router.address, keeper:keeper.publicKey })).instructions;
    if (!instructions.length) return { requestedMint:mintKey.toBase58(), mint:mintKey.toBase58(),
      scope:'per-mint-v3', router:router.address.toBase58(), status:'nothing-to-collect',
      beforeLamports, afterLamports:beforeLamports };
    const latest = await connection.getLatestBlockhash('confirmed');
    const transaction = new Transaction().add(...instructions);
    transaction.recentBlockhash = latest.blockhash; transaction.feePayer = keeper.publicKey;
    transaction.lastValidBlockHeight = latest.lastValidBlockHeight;
    let reservation=null;
    if(qa){assertQaAncillaryScope(qa.configuration,{cluster:solanaCluster,mint:String(mintKey),authority:String(v3Authority.publicKey),keeper:String(keeper.publicKey),programId:v3ProgramId,approvedHash:env.FUNDED_V3_PROGRAM_DATA_SHA256});const maximumDebitLamports=await quoteQaAncillaryMaximum({connection,transaction,configuration:qa.configuration,kind:'collection',maximumRentLamports:'0'});reservation=await reserveQaAncillaryAttempt({store,mint:String(mintKey),kind:'collection',transaction,maximumDebitLamports});if(!reservation)throw Error('Enrolled QA ancillary fence disappeared before collection.');await assertQaAncillaryHeld({store,mint:String(mintKey),attemptId:reservation.attemptId,transaction});keeper=keeperKeypair();if(!keeper||String(keeper.publicKey)!==qa.configuration.keeper)throw Error('QA collection keeper differs from enrollment.');}
    const signature = await sendAndConfirmTransaction(connection, transaction, [keeper], {beforeSign,beforeSend,onSigned:async signed=>{if(qa)await bindQaAncillarySigned({store,mint:String(mintKey),attemptId:reservation.attemptId,transaction});await onSigned({
      ...signed,requestedMint:mintKey.toBase58(),mint:mintKey.toBase58(),scope:'per-mint-v3',
      router:router.address.toBase58(),programId:v3ProgramId,beforeLamports,cluster:solanaCluster,
      status:'verification-pending',attribution:'unverified',onchainVerified:false,
    });if(qa)await assertQaAncillaryHeld({store,mint:String(mintKey),attemptId:reservation.attemptId,transaction,requireSigned:true});}});
    if(qa)await reconcileQaAncillaryAttempt({store,mint:String(mintKey),signature,connection});
    const afterLamports = await connection.getBalance(router.address, 'confirmed').catch(() => null);
    let proof = null;
    try { proof = await loadFinalizedV3PumpCollection({ connection, signature,cluster:solanaCluster,
      programId:v3ProgramId, mint:mintKey, launch }); } catch {}
    if (!proof || proof.signature !== signature || proof.mint !== mintKey.toBase58()
      || proof.router !== router.address.toBase58() || proof.expectedLamports <= 0n
      || proof.expectedLamports > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { requestedMint:mintKey.toBase58(), mint:mintKey.toBase58(), scope:'per-mint-v3',
        attribution:'unverified', onchainVerified:false, router:router.address.toBase58(),
        programId:v3ProgramId, signature, beforeLamports, afterLamports,
        cluster:solanaCluster, status:'verification-pending',
        reason:'The finalized V3 Pump collection and exact router credit need reconciliation.' };
    }
    return { requestedMint:mintKey.toBase58(), mint:mintKey.toBase58(), scope:'per-mint-v3',
      attribution:'mint-verified', onchainVerified:true, router:router.address.toBase58(),
      programId:v3ProgramId, signature, beforeLamports, afterLamports,
      collectedLamports:Number(proof.expectedLamports), claimId:proof.claimId.toString('hex'),
      slot:proof.slot, cluster:solanaCluster, status:'collected' };
  }

  return { keeperKeypair, referralPayoutKeypair, routerAuthorityKeypair,
    v3AuthorityKeypair, v3RouterConfig,
    launchPolicyConfig, executeSolPayout, reconcileSolPayout, collectPumpCreatorFees };
}
