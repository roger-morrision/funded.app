import {createXFinalizedTransactionMemo} from './x-finalized-transaction-memo.mjs';

// One execute operation owns the ordinary connection. Explicit configurations
// belong to their proof/abort scope and must retain the caller's fetch function.
export function createXClaimRpcScope(connectionFactory,url) {
  let ordinary;
  const create=options=>{
    const connection=options===undefined?connectionFactory(url):connectionFactory(url,options);
    return typeof connection?.getTransaction==='function'?createXFinalizedTransactionMemo(connection):connection;
  };
  return (requestedUrl=url,options)=>{
    if(requestedUrl!==url)throw new Error('The X claim RPC scope changed.');
    if(options!==undefined)return create(options);
    return ordinary??=create();
  };
}
