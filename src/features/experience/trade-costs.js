import {Transaction,SystemProgram,SystemInstruction} from '@solana/web3.js';
import {ASSOCIATED_TOKEN_PROGRAM_ID,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,unpackMint,getAccountLen,getExtensionTypes,getAccountTypeOfMintType,ExtensionType} from '@solana/spl-token';

// A paired buy pays its actual new token accounts in SOL. Deduplicate the
// idempotent ATA instructions, then price only absent accounts and message fees.
export async function estimateTradeAccountCosts(connection,trade){
  const atas=new Map();let extra=0n;
  for(const instruction of trade.instructions){
    if(instruction.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)&&instruction.keys[0].pubkey.equals(trade.user))
      atas.set(instruction.keys[1].pubkey.toBase58(),instruction);
    if(instruction.programId.equals(SystemProgram.programId)){
      const type=SystemInstruction.decodeInstructionType(instruction);
      if(type==='Create'){
        const created=SystemInstruction.decodeCreateAccount(instruction);
        if(created.fromPubkey.equals(trade.user))extra+=BigInt(created.lamports);
      }
    }
  }
  const entries=[...atas.values()];
  const [accounts,latest]=await Promise.all([entries.length?connection.getMultipleAccountsInfo(entries.map(ix=>ix.keys[1].pubkey),'confirmed'):[],
    connection.getLatestBlockhash('confirmed')]);
  if(!Array.isArray(accounts)||accounts.length!==entries.length)throw Error('New trade account costs are unavailable. Refresh before signing.');
  const missing=entries.filter((_,index)=>!accounts[index]),token2022=new Map();
  for(const ix of missing)if(ix.keys[5].pubkey.equals(TOKEN_2022_PROGRAM_ID))token2022.set(ix.keys[3].pubkey.toBase58(),ix.keys[3].pubkey);
  const mintKeys=[...token2022.values()],mintAccounts=mintKeys.length?await connection.getMultipleAccountsInfo(mintKeys,'confirmed'):[];
  const lengths=new Map();
  for(let index=0;index<mintKeys.length;index++){
    const mint=unpackMint(mintKeys[index],mintAccounts[index],TOKEN_2022_PROGRAM_ID);
    lengths.set(mintKeys[index].toBase58(),getAccountLen([...getExtensionTypes(mint.tlvData).map(getAccountTypeOfMintType),ExtensionType.ImmutableOwner]));
  }
  const sizes=missing.map(ix=>{
    if(ix.keys[5].pubkey.equals(TOKEN_PROGRAM_ID))return 165;
    if(ix.keys[5].pubkey.equals(TOKEN_2022_PROGRAM_ID))return lengths.get(ix.keys[3].pubkey.toBase58());
    throw Error('The trade token account program is unavailable.');
  });
  const rent=new Map(await Promise.all([...new Set(sizes)].map(async size=>{
    const amount=await connection.getMinimumBalanceForRentExemption(size,'confirmed');
    if(!Number.isSafeInteger(amount)||amount<0)throw Error('Trade account rent could not be verified.');
    return [size,BigInt(amount)];
  })));
  const transaction=new Transaction({feePayer:trade.user,recentBlockhash:latest.blockhash}).add(...trade.instructions);
  const fee=await connection.getFeeForMessage(transaction.compileMessage(),'confirmed');
  if(!Number.isSafeInteger(fee?.value)||fee.value<0)throw Error('Trade network fee could not be verified.');
  return String(extra+BigInt(fee.value)+sizes.reduce((total,size)=>total+rent.get(size),0n));
}

// Read-only fee estimation for the exact prepared instruction set. The wallet shows final costs.
export async function estimateTradeNetworkFee(app, trade) {
  let timer;
  try {
    return await Promise.race([(async () => {
      const connection = await app.getTradePreviewConnection();
      if (typeof connection.getFeeForMessage !== 'function') return null;
      const { Transaction } = await app.getSolana();
      const latest = await connection.getLatestBlockhash('confirmed');
      const transaction = new Transaction({feePayer:trade.user, recentBlockhash:latest.blockhash}).add(...trade.instructions);
      const fee = await connection.getFeeForMessage(transaction.compileMessage(), 'confirmed');
      return Number.isSafeInteger(fee?.value) && fee.value >= 0 ? String(fee.value) : null;
    })(), new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500); })]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}
