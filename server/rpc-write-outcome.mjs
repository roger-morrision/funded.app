export const RPC_WRITE_OUTCOME_HEADER='x-funded-rpc-write-outcome';
// Server-owned evidence that survives nested gateway normalization.
export const RPC_WRITE_OUTCOME=Symbol('rpc-write-outcome');
export const RPC_WRITE_UNSENT='v1-unsent';
export const RPC_WRITE_COMPLETED='v1-completed';
export const RPC_WRITE_UNCONFIRMED='v1-unconfirmed';

export const writableRpcMethod=method=>method==='sendTransaction'||method==='requestAirdrop';
const hasResult=body=>Boolean(body&&typeof body==='object'&&Object.hasOwn(body,'result'));
export const rpcHttpRateRefused=(status,body)=>status===429&&!Array.isArray(body)&&!hasResult(body);

export function matchedRpcWriteOutcome(id,response){
  if(!response||response.jsonrpc!=='2.0'||response.id!==id
    ||!(typeof id==='string'||Number.isSafeInteger(id))
    ||Object.hasOwn(response,'method')||hasResult(response)===Object.hasOwn(response,'error'))return false;
  return hasResult(response)
    ?typeof response.result==='string'&&response.result.length>0
    :Number.isInteger(response.error?.code)&&typeof response.error?.message==='string';
}

export function providerRpcWriteOutcome(id,response){
  if(response[RPC_WRITE_OUTCOME])return response[RPC_WRITE_OUTCOME];
  if(rpcHttpRateRefused(response.status,response.body))return RPC_WRITE_UNSENT;
  if(response.status!==200||!matchedRpcWriteOutcome(id,response.body))return RPC_WRITE_UNCONFIRMED;
  return response.body.error?.code===429?RPC_WRITE_UNSENT:RPC_WRITE_COMPLETED;
}
