import {processLifecycle} from './process-lifecycle.mjs';
import assert from 'node:assert/strict';
const ownedStores=new WeakMap();
export function originalProcessStore(store){
  const owned=ownedStores.get(store);if(!owned)return store;
  for(const [name,method]of owned.methods)assert.equal(store[name],method,'Owned process store method changed.');
  return owned.store;
}

// Track the entire repository method, including COMMIT/ROLLBACK and finally.
// This wrapper preserves the private pool and exposes no connection capability.
export function ownProcessStore(store,{lifecycle=processLifecycle}={}){
  const owned={...store};
  const active=new Set();
  if(typeof store.close!=='function'&&typeof store.filePath==='string')owned.close=async()=>{};
  for(const [name,method]of Object.entries(store)){
    if(typeof method==='function'&&name!=='close')owned[name]=(...args)=>{
      const pending=lifecycle.runOperation('store',()=>method.apply(store,args));
      active.add(pending);void pending.then(()=>active.delete(pending),()=>active.delete(pending));return pending;
    };
  }
  Object.defineProperty(owned,'drain',{configurable:true,value:async()=>{while(active.size)await Promise.allSettled([...active]);}});
  ownedStores.set(owned,{store,methods:Object.entries(owned).filter(([,method])=>typeof method==='function')});
  return owned;
}

// A lost transaction finalizer acknowledgement is not an ordinary validation
// refusal. Keep this evidence after the request catches its database error.
export function observePostgresDurability(pool,{lifecycle=processLifecycle,onUncertain=()=>{},beforeWriteCommit=null}={}){
  const connect=pool.connect.bind(pool),observed=new WeakSet();
  const observe=client=>{
    if(!observed.has(client)){
      observed.add(client);const query=client.query.bind(client);let readOnly=false;
      client.query=(...parameters)=>{
        const sql=typeof parameters[0]==='string'?parameters[0]:parameters[0]?.text;
        const command=/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.exec(sql||'')?.[1]?.toUpperCase();
        if(!command)return query(...parameters);
        const complete=(error,result)=>{
          if(error){if(command!=='BEGIN'&&!readOnly){lifecycle.recordFailure({group:'operation',name:'postgres-finalizer'});onUncertain();}throw error;}
          if(command==='BEGIN'){readOnly=/\bREAD\s+ONLY\b/i.test(sql);return result;}
          if(!readOnly&&result?.command!==command){
            lifecycle.recordFailure({group:'operation',name:'postgres-finalizer'});
            onUncertain();
            throw Object.assign(new Error('PostgreSQL finalizer acknowledgment unconfirmed.'),{code:'PG_COMMIT_UNCONFIRMED'});
          }
          readOnly=false;return result;
        };
        const callback=parameters.at(-1),run=()=>{
          if(typeof callback==='function')return query(...parameters.slice(0,-1),(error,result)=>{
            let output;try{output=complete(error,result);}catch(failure){callback(failure);return;}callback(null,output);
          });
          return Promise.resolve().then(()=>query(...parameters)).then(result=>complete(null,result),error=>complete(error));
        };
        if(command==='COMMIT'&&!readOnly&&beforeWriteCommit){
          const refused=error=>{lifecycle.recordFailure({group:'operation',name:'postgres-durability'});onUncertain();if(typeof callback==='function'){callback(error);return;}throw error;};
          let guard;try{guard=beforeWriteCommit(query);}catch(error){return refused(error);}
          if(guard&&typeof guard.then==='function')return Promise.resolve(guard).then(run,refused);
        }
        return run();
      };
    }
    return client;
  };
  pool.connect=(...args)=>{
    const callback=args.at(-1);
    if(typeof callback==='function')return connect(...args.slice(0,-1),(error,client,release)=>callback(error,error?client:observe(client),release));
    return connect(...args).then(observe);
  };
  return pool;
}
