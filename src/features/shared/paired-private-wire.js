import {Buffer} from 'buffer';
import bs58 from 'bs58';
import {ComputeBudgetProgram,PublicKey,Transaction} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction,getAssociatedTokenAddressSync,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {buildTokenApprovalInstruction,buildTokenDisbursementInstruction} from '../../../mint-router-v3-token.js';

const check=condition=>{if(!condition)throw Error('The paired payout, signing order or fee quote changed. Refresh your rewards.');};
const digest=async message=>Buffer.from(await crypto.subtle.digest('SHA-256',Uint8Array.from(message))).toString('hex');
const decode=encoded=>{
  check(typeof encoded==='string'&&encoded.length>0&&encoded.length<=1644);
  const tx=Transaction.from(Buffer.from(encoded,'base64'));
  check(tx.serialize({requireAllSignatures:false}).toString('base64')===encoded);
  return tx;
};

// Only the two optional bounded compute instructions can precede funding.
function priority(tx,instructions){
  check(instructions.length<=2);
  if(!instructions.length)return;
  const units=Buffer.from(instructions[0].data).readUInt32LE(1);
  check(units>0&&units<=1400000);
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({units}));
  if(instructions.length===2){
    const microLamports=Buffer.from(instructions[1].data).readBigUInt64LE(1);
    check(microLamports>0n&&BigInt(units)*microLamports<=5000000n*1000000n);
    tx.add(ComputeBudgetProgram.setComputeUnitPrice({microLamports}));
  }
}

// Rebuild the entire expected message. The withdrawal identifier and the
// referral creator come from the prepared accounts. The primary independently
// proves both against the native ledger and launch before it may countersign.
export async function verifyPairedPrompt(appState,item,deployment){
  const {wallet,mint,quoteMint,tokenProgram,kind,level,blockhash}=item;
  const {authority,programId}=deployment,owner=new PublicKey(wallet),program=new PublicKey(tokenProgram),quote=new PublicKey(quoteMint);
  const tx=decode(item.unsignedTransactionBase64),funding=tx.instructions.at(-1);
  check([String(TOKEN_PROGRAM_ID),String(TOKEN_2022_PROGRAM_ID)].includes(tokenProgram)
    &&tx.signatures.length===2&&tx.signatures.every(s=>!s.signature)
    &&String(tx.signatures[0].publicKey)===wallet&&String(tx.signatures[1].publicKey)===authority
    &&Number.isSafeInteger(item.lastValidBlockHeight)&&item.lastValidBlockHeight>0
    &&await digest(tx.serializeMessage())===item.messageHash);
  const expected=new Transaction({feePayer:owner,recentBlockhash:blockhash});
  const recipient=getAssociatedTokenAddressSync(quote,owner,true,program);
  priority(expected,tx.instructions.slice(0,kind==='creator'?-2:-3));
  expected.add(createAssociatedTokenAccountIdempotentInstruction(owner,recipient,owner,quote,program));
  const category=kind==='creator'?0:level+1;
  const terms={programId,mint,quoteMint,authority,category,beneficiary:category?category+2:0,
    creator:category?funding.keys[1].pubkey:wallet,withdrawalId:funding.data.subarray(8,40),
    amount:BigInt(item.intendedAmountUnits),agency:true,automation:true};
  if(category)expected.add(buildTokenApprovalInstruction({...terms,recipient:wallet}));
  expected.add(buildTokenDisbursementInstruction({...terms,tokenProgram,recipientOwner:wallet}));
  check(expected.serializeMessage().equals(tx.serializeMessage()));
  const rpc=await appState.getTradePreviewConnection();
  // A wallet can close its empty ATA before the idempotent instruction lands.
  // Keep recreation rent in the approval ceiling even for an existing account.
  const [fee,ata,rent,balance]=await Promise.all([rpc.getFeeForMessage(expected.compileMessage(),'confirmed'),rpc.getAccountInfo(recipient,'confirmed'),
    rpc.getMinimumBalanceForRentExemption(program.equals(TOKEN_PROGRAM_ID)?165:170,'confirmed'),rpc.getBalance(owner,'confirmed')]);
  check(Number.isSafeInteger(fee.value)&&fee.value>0&&String(fee.value)===item.networkFeeLamports
    &&Number.isSafeInteger(rent)&&rent>0&&(ata===null||String(ata.owner)===tokenProgram)
    &&String(BigInt(fee.value)+BigInt(rent))===item.maximumWalletDebitLamports);
  check(Number.isSafeInteger(balance)&&balance>=0);
  return BigInt(balance);
}

export async function savedPairedApproval(storage,generationId,item,deployment){
  const {wallet,mint,intentId,blockhash,lastValidBlockHeight,unsignedTransactionBase64}=item;
  const value=storage.getItem(['funded.paired-claim.approval.v1',wallet,generationId,intentId].join(':'));
  if(value===null)return null;
  const {transactionBase64,...identity}=JSON.parse(value);
  check(JSON.stringify(identity)===JSON.stringify({version:1,wallet,generationId,mint,intentId,phase:'funding',blockhash,lastValidBlockHeight,unsignedTransactionBase64}));
  const tx=decode(transactionBase64);
  check(tx.signatures.length===2&&String(tx.signatures[0].publicKey)===wallet&&tx.signature
    &&String(tx.signatures[1].publicKey)===deployment.authority&&!tx.signatures[1].signature
    &&tx.recentBlockhash===blockhash&&tx.verifySignatures(false)
    &&await digest(tx.serializeMessage())===item.messageHash&&tx.serializeMessage().equals(decode(unsignedTransactionBase64).serializeMessage()));
  return {transactionBase64,signature:bs58.encode(tx.signature)};
}
