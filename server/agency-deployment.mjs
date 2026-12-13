import {PublicKey} from '@solana/web3.js';
import {deriveAgencyConfigV3,decodeAgencyConfigV3,agencyProtocolSplit} from '../agency-mint-router-v3.js';
import {readProgramDataEvidence} from './automatic-reward-chain.mjs';
import {verifyFeeRouterAccount} from '../fee-router.js';
import {agencyReleaseVerified} from './agency-release.mjs';
import {assertRpcNetwork,requireSolanaCluster} from '../solana-network.js';
import {trackProcessOperation} from './process-lifecycle.mjs';

export async function readAgencyDeployment({connection,programId,approvedHash,authority,cluster='devnet',
  readProgram=readProgramDataEvidence,verifyRouter=verifyFeeRouterAccount,verifyRelease=agencyReleaseVerified}){
  await assertRpcNetwork(connection,cluster);
  const [evidence,router,account]=await Promise.all([
    trackProcessOperation('agency-program',()=>readProgram(connection,programId,cluster==='devnet'?{}:{cluster,rpcUrl:''})),
    trackProcessOperation('agency-router',()=>verifyRouter({connection,programId,commitment:'finalized'})),
    trackProcessOperation('agency-config-account',()=>connection.getAccountInfo(deriveAgencyConfigV3(programId).address,'finalized')),
  ]);
  const releaseOk=verifyRelease(evidence,programId,approvedHash,{cluster});
  const authorityOk=Boolean(router.authority&&authority&&router.authority.equals(new PublicKey(authority)));
  if(!releaseOk||!router.verified||!authorityOk)
    throw new Error(`Reviewed agency binary and current network authority are not verified (binary ${releaseOk?'ok':'mismatch'}; router ${router.reason||'unverified'}; authority ${authorityOk?'ok':'mismatch'}).`);
  const config=decodeAgencyConfigV3(account,programId);
  return{verified:true,programId:String(programId),approvedHash,authority:new PublicKey(authority).toBase58(),
    ...config,protocolSplit:agencyProtocolSplit(config.protocolUnits)};
}
export function agencyWorkerHealth(state,{programId,approvedHash,authority,revision,build,cluster='devnet',now=Date.now()}){
  requireSolanaCluster(cluster);
  const row=state.adminSettings?.agencyWorker;
  return Boolean(row?.status==='ready'&&row.version==='agency-executor-v1'&&row.cluster===cluster
    &&row.programId===String(programId)&&row.approvedHash===approvedHash&&row.authority===String(authority)
    &&row.configRevision===String(revision)&&typeof build==='string'&&build.length>0&&row.build===build
    &&/^\d{1,30}$/.test(String(row.xAccountId))&&row.capabilities?.join(',')==='x-promotion,buyback-100k,buyback-300k'
    &&Number.isSafeInteger(Date.parse(row.checkedAt))&&now-Date.parse(row.checkedAt)>=0&&now-Date.parse(row.checkedAt)<90000);
}
export function agencyBuybackWorkerHealth(state,{programId,approvedHash,authority,revision,build,cluster='devnet',now=Date.now()}){
  requireSolanaCluster(cluster);
  const row=state.adminSettings?.agencyBuybackWorker;
  return Boolean(row?.status==='ready'&&row.version==='agency-buyback-executor-v1'&&row.cluster===cluster
    &&row.programId===String(programId)&&row.approvedHash===approvedHash&&row.authority===String(authority)
    &&row.configRevision===String(revision)&&/^[a-f0-9]{40}$/.test(String(build))&&row.build===build
    &&row.capabilities?.join(',')==='buyback-100k,buyback-300k'
    &&Number.isSafeInteger(Date.parse(row.checkedAt))&&now-Date.parse(row.checkedAt)>=0&&now-Date.parse(row.checkedAt)<90000);
}
