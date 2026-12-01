import {VersionedMessage} from '@solana/web3.js';

const computeBudgetProgram='ComputeBudget111111111111111111111111111111';
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const bytes=value=>Array.from(value||[]);
function describe(message){
  const keys=(message.staticAccountKeys||message.accountKeys).map(key=>key.toBase58());
  const lookups=(message.addressTableLookups||[]).map(row=>({
    accountKey:row.accountKey.toBase58(),writable:bytes(row.writableIndexes),readonly:bytes(row.readonlyIndexes),
  }));
  const loaded=[...lookups.flatMap(row=>row.writable.map(index=>`${row.accountKey}:${index}`)),
    ...lookups.flatMap(row=>row.readonly.map(index=>`${row.accountKey}:${index}`))];
  const keyRef=index=>keys[index]||loaded[index-keys.length]||`invalid:${index}`;
  const instructions=(message.compiledInstructions||message.instructions).map(ix=>({
    program:keyRef(ix.programIdIndex),data:typeof ix.data==='string'?ix.data:bytes(ix.data),
    accounts:bytes(ix.accountKeyIndexes||ix.accounts).map(index=>({
      key:keyRef(index),signer:message.isAccountSigner(index),writable:message.isAccountWritable(index),
    })),
  }));
  return {keys,lookups,instructions};
}

// Diagnostic only. No signed bytes, keys, instruction data or authorization
// decisions leave this function. Exact launch-message validation stays separate.
export function classifyLaunchMessageChange(originalMessage,returnedMessage){
  try{
    const originalBytes=bytes(originalMessage),returnedBytes=bytes(returnedMessage);
    const a=VersionedMessage.deserialize(Uint8Array.from(originalBytes));
    const b=VersionedMessage.deserialize(Uint8Array.from(returnedBytes));
    const before=describe(a),after=describe(b);
    const added=after.instructions.length-before.instructions.length;
    const prefixAdded=added>0&&after.instructions.slice(0,added).every(ix=>ix.program===computeBudgetProgram);
    const business=prefixAdded?after.instructions.slice(added):after.instructions;
    return {
      parseable:true,exactMessageChanged:!equal(originalBytes,returnedBytes),
      versionChanged:a.version!==b.version,
      blockhashChanged:a.recentBlockhash!==b.recentBlockhash,
      headerChanged:!equal(a.header,b.header),
      staticAccountKeysChanged:!equal(before.keys,after.keys),
      addressTableLookupsChanged:!equal(before.lookups,after.lookups),
      originalInstructionCount:before.instructions.length,returnedInstructionCount:after.instructions.length,
      computeBudgetPrefixAdded:prefixAdded,
      businessInstructionsChanged:!equal(before.instructions,business),
      instructionProgramsChanged:!equal(before.instructions.map(ix=>ix.program),business.map(ix=>ix.program)),
      instructionDataChanged:!equal(before.instructions.map(ix=>ix.data),business.map(ix=>ix.data)),
      instructionAccountsChanged:!equal(before.instructions.map(ix=>ix.accounts),business.map(ix=>ix.accounts)),
    };
  }catch{return {parseable:false,exactMessageChanged:true};}
}
