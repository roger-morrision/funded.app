import {AUTOMATIC_REWARDS} from '../automatic-rewards.js';
import {createRewardScheduler,holderFundingMinimumLamports} from './reward-scheduler.mjs';
import {QA_HOLDER_POLICY,qaHolderMinimums,qaShortHolderMintSelected} from './devnet-qa-minimums.mjs';

// Registers the token's holder schedule (if needed) and records the finalized
// reward-vault funding for each settlement it covers. A combined transfer enrolls
// every member with its own share and the shared funding signature.
export async function enrollHolderPools({rewardStore,schedulerFactory=createRewardScheduler,chain,launch,mint,
  recipient,funded,members,total,solanaCluster,env=process.env}){
  if(!funded?.balanceDeltaVerified||funded.amount!==String(total)||funded.recipient!==recipient)
    throw new Error('Holder pool enrollment requires exact finalized V3 reward funding.');
  if(!rewardStore)throw new Error('V3 holder reward ledger is unavailable.');
  const activatedAt=Number(launch.createdTimestamp);
  // The chain's block time is stable across retries, so an interrupted enrollment can be repeated exactly.
  const fundedAt=Number.isSafeInteger(funded.blockTime)&&funded.blockTime>0?funded.blockTime
    :Math.floor(Date.parse(funded.finalizedAt)/1000);
  if(!Number.isSafeInteger(activatedAt)||activatedAt<=0||!Number.isSafeInteger(fundedAt)||fundedAt<activatedAt)
    throw new Error('Verified launch and funding times are required for holder enrollment.');
  const scheduler=schedulerFactory({store:rewardStore,chain,
    indexer:{capture:async()=>{throw new Error('Funding enrollment does not capture holder snapshots.');}}});
  const existingProgram=(await rewardStore.read()).programs?.[mint];
  const qaShort=qaShortHolderMintSelected(mint,solanaCluster,env);
  const qaMinimums=qaHolderMinimums(mint,solanaCluster,env);
  const eligibilityPolicy=qaMinimums?QA_HOLDER_POLICY:'usd-20-hourly-v1';
  if(qaShort)holderFundingMinimumLamports({mint,periodSeconds:300,eligibilityPolicy,qaMinimums},{...env,SOLANA_CLUSTER:'devnet'});
  if(existingProgram&&(existingProgram.activatedAt!==activatedAt||existingProgram.asset!=='SOL'))
    throw new Error('Holder schedule conflicts with the verified V3 launch.');
  if(qaShort&&existingProgram&&![300,3600,86400].includes(existingProgram.periodSeconds))
    throw new Error('The QA holder schedule conflicts with an existing reward period.');
  const periodSeconds=qaShort?300:AUTOMATIC_REWARDS.periodSeconds;
  const excludedWallets=[...new Set([...(existingProgram?.excludedWallets||[]),recipient])];
  const same=existingProgram&&existingProgram.periodSeconds===periodSeconds
    &&existingProgram.eligibilityPolicy===eligibilityPolicy
    &&JSON.stringify(existingProgram.qaMinimums||null)===JSON.stringify(qaMinimums);
  if(!same||!existingProgram.excludedWallets?.includes(recipient)){
    const firstPeriodStart=!same?Math.ceil(Math.max(activatedAt,fundedAt,Math.floor(Date.now()/1000))/periodSeconds)*periodSeconds
      :existingProgram.firstPeriodStart;
    await scheduler.register({mint,asset:'SOL',activatedAt,excludedWallets,eligibilityPolicy,qaMinimums,periodSeconds,
      sampleIntervalSeconds:qaShort?60:AUTOMATIC_REWARDS.sampleIntervalSeconds,payoutDelaySeconds:0,firstPeriodStart});
  }
  for(const member of members)
    await scheduler.recordFundedPool({id:`v3:${member.ledgerKey}`,mint,asset:'SOL',amount:String(member.amount),
      fundingSignature:funded.signature,balanceDeltaVerified:true,fundedAt});
}
