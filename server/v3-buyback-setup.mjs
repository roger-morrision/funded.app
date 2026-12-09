import {PublicKey,SystemProgram} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,getAssociatedTokenAddressSync,NATIVE_MINT,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {PUMP_AMM_PROGRAM_ID} from '@pump-fun/pump-swap-sdk';
import {isCurveBuy,validateCurveBuy} from './v3-buyback-curve.mjs';

const BUY=Buffer.from([102,6,61,18,1,218,235,234]);

// SDK output includes optional pool extension and account setup. Only this
// buy supplies CPI accounts; the router constructs its own bounded exact buy.
export function selectV3PumpBuy(instructions){
  const buys=instructions.filter(ix=>ix.programId?.equals(PUMP_AMM_PROGRAM_ID)
    &&Buffer.from(ix.data||[]).length===25&&Buffer.from(ix.data).subarray(0,8).equals(BUY));
  if(buys.length!==1)throw new Error('An exact unique PumpSwap buy instruction is required.');
  return buys[0];
}

// Front canonical fee-account rent with the authority in the same atomic
// transaction so category funds pay only for the bounded purchase.
export function v3BuybackFeeSetup({pumpBuyInstruction:buy,authority,curveCreatorVaultRentLamports='0',includeBaseAccount=true}){
  if(isCurveBuy(buy)){
    validateCurveBuy(buy,{mint:buy.keys?.[2]?.pubkey,vault:buy.keys?.[6]?.pubkey,baseTokenProgram:buy.keys?.[8]?.pubkey});
    const raw=String(curveCreatorVaultRentLamports);
    if(!/^(0|[1-9]\d{0,6})$/.test(raw)||BigInt(raw)>5000000n)throw Error('Invalid curve creator-vault rent.');
    // A first trade may also fund Pump's system-owned creator-fee vault. Keep
    // that account deposit outside the category's protected purchase budget.
    return BigInt(raw)>0n?[SystemProgram.transfer({fromPubkey:new PublicKey(authority),
      toPubkey:buy.keys[9].pubkey,lamports:BigInt(raw)})]:[];
  }
  if(!buy?.programId?.equals(PUMP_AMM_PROGRAM_ID)||!Buffer.from(buy.data||[]).subarray(0,8).equals(BUY)
    ||![25,26,27].includes(buy.keys?.length))throw new Error('Reviewed PumpSwap fee accounts are required.');
  const payer=new PublicKey(authority),pairs=[[9,10],[18,17],[buy.keys.length-2,buy.keys.length-1]],seen=new Set();
  const fees=pairs.flatMap(([ownerIndex,ataIndex])=>{
    const owner=buy.keys[ownerIndex].pubkey,ata=buy.keys[ataIndex].pubkey;
    if(!getAssociatedTokenAddressSync(NATIVE_MINT,owner,true,TOKEN_PROGRAM_ID).equals(ata))
      throw new Error('PumpSwap fee custody is not its canonical SOL token account.');
    const key=ata.toBase58();if(seen.has(key))return[];seen.add(key);
    return[createAssociatedTokenAccountIdempotentInstruction(payer,ata,owner,NATIVE_MINT,TOKEN_PROGRAM_ID)];
  });
  if(!includeBaseAccount)return fees; // Exact historical receipt layout only.
  const baseProgram=buy.keys[11].pubkey,mint=buy.keys[3].pubkey,vault=buy.keys[1].pubkey,ata=buy.keys[5].pubkey;
  if(![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(program=>program.equals(baseProgram)))
    throw new Error('Unsupported buyback base token program.');
  if(!getAssociatedTokenAddressSync(mint,vault,true,baseProgram).equals(ata))
    throw new Error('Buyback base custody is not its canonical base token account.');
  // Deployed router schemas validate this account before their idempotent
  // creation CPI. Front its rent atomically without charging the fee vault.
  return[createAssociatedTokenAccountIdempotentInstruction(payer,ata,vault,mint,baseProgram),...fees];
}

export async function verifyV3BuybackAuthorityReserve({connection,transaction,authority,priceSigner,setupCount,feeCommitment='finalized',minContextSlot=null}){
  const signer=new PublicKey(authority);
  if(!Number.isInteger(setupCount)||setupCount<0||setupCount>4
    ||transaction.message.header.numRequiredSignatures!==(priceSigner?2:1)||!transaction.message.staticAccountKeys[0].equals(signer)
    ||(priceSigner&&!transaction.message.staticAccountKeys[1].equals(priceSigner)))
    throw new Error('A bounded authority-only buyback is required.');
  const [fee,balance,...rents]=await Promise.all([
    connection.getFeeForMessage(transaction.message,feeCommitment),connection.getBalance(signer,'finalized'),
    ...[10240,209,256,165].map(size=>connection.getMinimumBalanceForRentExemption(size,'finalized'))]);
  if(minContextSlot!==null&&(!Number.isSafeInteger(fee?.context?.slot)||fee.context.slot<minContextSlot))throw Error('Buyback reserve fee response predates its signing context.');
  if(![fee.value,balance].every(value=>Number.isSafeInteger(value)&&value>=0)
    ||!rents.every(value=>Number.isSafeInteger(value)&&value>0))
    throw new Error('Verified buyback fees, rent and payer balance are unavailable.');
  const maximumRent=BigInt(rents[0])*2n+BigInt(rents[1])+BigInt(rents[2])+BigInt(rents[3])*BigInt(setupCount);
  return{ready:BigInt(balance)-BigInt(fee.value)-maximumRent>=3000000000n,
    maximumRentLamports:String(maximumRent),feeLamports:String(fee.value)};
}
