import {PublicKey,SystemProgram,TransactionInstruction} from '@solana/web3.js';
import {Buffer} from 'buffer';
import {validateServiceFees} from '../../../service-fees.js';
import {launchServiceMemo} from '../../../launch-service-fee.js';

// Read-only fee facts for simulation. This object has no quote ID and is never
// accepted by the private prepare/submit path as a payment authorization.
export async function readCustodyStandardEstimate(app,session){
 const result=await app.apiRequest('/api/v3-launch-config',{cache:'no-store'});app.assertWalletSessionCurrent(session);
 const config=result?.available?result.data:null,expected=app.feeRouterState?.v3FeeRouter;
 if(config?.ready!==true||config.standardLaunch!==true||config.cluster!=='devnet'
  ||config.programId!==expected?.programId||config.initialAuthority!==expected.initialAuthority
  ||JSON.stringify(config.generationAdmission)!==JSON.stringify(expected.generationAdmission)
  ||JSON.stringify(config.reserve)!==JSON.stringify(expected.reserve)||JSON.stringify(config.agency)!==JSON.stringify(expected.agency)
  ||JSON.stringify(config.protocolSplit)!==JSON.stringify(expected.split)||JSON.stringify(config.serviceFees)!==JSON.stringify(expected.serviceFees))
  throw Error('The private Standard launch configuration changed. Refresh its checks.');
 const fees=config.serviceFees,policy=validateServiceFees(fees?.policy);
 if(!Number.isSafeInteger(fees.revision)||fees.revision<0||!/^[a-f0-9]{64}$/.test(fees.hash||''))throw Error('Private launch fee facts are unavailable.');
 const recipient=new PublicKey(fees.recipient).toBase58();if(recipient===session.address)throw Error('The launch fee recipient cannot be the creator.');
 return {id:null,estimateOnly:true,payer:session.address,cluster:'devnet',policyHash:fees.hash,recipient,amountLamports:policy.launchLamports,createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString()};
}
export function custodyStandardEstimateInstructions({payer,mint,estimate,escrowReceiptMarker=false}){
 if(estimate?.estimateOnly!==true||estimate.id!==null||estimate.payer!==String(payer)||estimate.cluster!=='devnet'
  ||!/^(0|[1-9]\d{0,9})$/.test(estimate.amountLamports)||!Number.isFinite(Date.parse(estimate.expiresAt))||Date.parse(estimate.expiresAt)<=Date.now())throw Error('A current private launch estimate is required.');
 const amount=BigInt(estimate.amountLamports);if(amount>5000000000n)throw Error('The launch estimate exceeds the service fee limit.');
 return [...(amount?[SystemProgram.transfer({fromPubkey:new PublicKey(payer),toPubkey:new PublicKey(estimate.recipient),lamports:amount})]:[]),
  ...(escrowReceiptMarker?[]:[new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),keys:[],data:Buffer.from(launchServiceMemo(String(mint),'0000000000000000'))})])];
}
