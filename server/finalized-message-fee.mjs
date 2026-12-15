import assert from 'node:assert/strict';

// web3.js 1.99.0 treats argument two as the commitment itself. Keep the
// caller's minimum slot as a hard fence on the returned finalized context.
export async function finalizedMessageFee(connection,message,minContextSlot){
 assert(Number.isSafeInteger(minContextSlot)&&minContextSlot>=0,'A safe minimum slot is required.');
 const fee=await connection.getFeeForMessage(message,'finalized');
 assert(Number.isSafeInteger(fee?.context?.slot)&&fee.context.slot>=minContextSlot
  &&Number.isSafeInteger(fee.value)&&fee.value>0,'A current positive finalized message fee is required.');
 return fee;
}
