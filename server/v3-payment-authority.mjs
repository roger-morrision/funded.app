const address=value=>typeof value==='string'?value:value?.pubkey?address(value.pubkey):value?.toBase58?.();
// A wallet-paid claim has the recipient first and the program authority among
// the other signers. The reviewed program instruction identifies its authority.
// This selects an input to the full receipt verifier; it never verifies a payout.
export function v3PaymentAuthority(transaction,programId){
 const message=transaction?.transaction?.message;
 const staticKeys=(message?.accountKeys||message?.staticAccountKeys||[]).map(address);
 const keys=[...staticKeys,...(transaction?.meta?.loadedAddresses?.writable||[]).map(address),...(transaction?.meta?.loadedAddresses?.readonly||[]).map(address)];
 const required=message?.header?.numRequiredSignatures;
 if(!Number.isSafeInteger(required)||required<1||required>staticKeys.length)return null;
 const instructions=(message.instructions||message.compiledInstructions||[]).filter(ix=>keys[ix.programIdIndex]===programId);
 if(!instructions.length)return null;
 const indexes=instructions.map(ix=>(ix.accounts||ix.accountKeyIndexes||[])[0]);
 if(indexes.some(index=>!Number.isSafeInteger(index)||index<0||index>=required)||new Set(indexes).size!==1)return null;
 return keys[indexes[0]];
}
