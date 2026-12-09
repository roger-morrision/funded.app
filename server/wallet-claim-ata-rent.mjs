import {PublicKey} from '@solana/web3.js';
import {ACCOUNT_SIZE,ExtensionType,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,getAccountLen,
 getAssociatedTokenAddressSync,unpackMint,unpackAccount} from '@solana/spl-token';

// Priority approval only: reserve the actual supported ATA allocation, including
// Token-2022 ImmutableOwner. Unknown mint extensions need a reviewed rent policy.
export async function walletClaimAtaRent({connection,mint,owner,destination,tokenProgram}){
 const quote=new PublicKey(mint),recipient=new PublicKey(owner),program=new PublicKey(tokenProgram),ata=new PublicKey(destination);
 if(![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].some(key=>key.equals(program))
  ||!getAssociatedTokenAddressSync(quote,recipient,true,program).equals(ata))throw Error('Unsupported claim token account.');
 const [mintInfo,account]=await Promise.all([connection.getAccountInfo(quote,'confirmed'),connection.getAccountInfo(ata,'confirmed')]);
 const decoded=unpackMint(quote,mintInfo,program);
 if(!decoded.isInitialized||decoded.tlvData.length)throw Error('Unsupported claim mint allocation.');
 if(account){
  const existing=unpackAccount(ata,account,program);
  if(!existing.isInitialized||existing.isFrozen||!existing.mint.equals(quote)||!existing.owner.equals(recipient))
   throw Error('Claim token account changed.');
  return 0;
 }
 const size=program.equals(TOKEN_2022_PROGRAM_ID)?getAccountLen([ExtensionType.ImmutableOwner]):ACCOUNT_SIZE;
 const rent=await connection.getMinimumBalanceForRentExemption(size,'confirmed');
 if(!Number.isSafeInteger(rent)||rent<=0)throw Error('Claim token account rent is unavailable.');
 return rent;
}
