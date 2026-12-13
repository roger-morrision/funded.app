import {AsyncLocalStorage} from 'node:async_hooks';
import {installSolanaRpcOperationTracker} from '../solana-network.js';

const GROUPS=Object.freeze(['http','worker','maintenance','claim','operation','feed']);
const failure=(code)=>Object.assign(new Error(code==='PROCESS_DRAIN_UNCONFIRMED'?'Process completion unconfirmed.':'Process work admission closed.'),{code,statusCode:503});

// Ownership follows real promises, independently of the response/cache lifetime.
// Scope objects contain no financial context and are never included in stats.
export function createProcessLifecycle(){
  const context=new AsyncLocalStorage(),sealed=new Set(),active=new Set(),failed=new Set();
  const groupsOf=groups=>groups===undefined?GROUPS:typeof groups==='string'?[groups]:groups;
  const validate=group=>{if(!GROUPS.includes(group))throw new TypeError('Unknown process lifecycle group.');};
  async function join(records){
    while(records.size)await Promise.allSettled([...records].map(record=>record.completion));
  }
  function start({group,name,fatal},work,parent,parentRecord){
    if(typeof work!=='function')throw new TypeError('Process work must be a function.');
    const children=new Set(),record={group,completion:null,failed:false};let open=true;
    let resolveCompletion;
    record.completion=new Promise(resolve=>{resolveCompletion=resolve;});
    active.add(record);parent?.add(record);
    const scope=Object.freeze({
      runChild(childName,childWork){
        if(!open)return Promise.reject(failure('PROCESS_SCOPE_CLOSED'));
        return start({group,name:childName,fatal:false},childWork,children,record);
      },
      async drain(){await join(children);if(record.failed)throw failure('PROCESS_DRAIN_UNCONFIRMED');},
    });
    let result;
    try{result=context.run(scope,()=>work(scope));if(!result||typeof result.then!=='function')open=false;}
    catch(error){open=false;result=Promise.reject(error);}
    const pending=Promise.resolve(result);
    // Keep the complete tree registered after its immediate caller returns.
    void pending.then(()=>finish(),()=>{if(fatal){failed.add(group);record.failed=true;}finish();});
    function finish(){
      open=false;
      void join(children).then(()=>{if(record.failed&&parentRecord)parentRecord.failed=true;active.delete(record);parent?.delete(record);resolveCompletion();});
    }
    return pending;
  }
  const lifecycle={
    runRoot({group,name,fatal=false},work){
      validate(group);
      if(sealed.has(group))return Promise.reject(failure('PROCESS_ADMISSION_CLOSED'));
      return start({group,name,fatal},work);
    },
    runOperation(name,work){
      const scope=context.getStore();
      return scope?scope.runChild(name,work):lifecycle.runRoot({group:'operation',name},work);
    },
    sealRoots(groups){for(const group of groupsOf(groups)){validate(group);sealed.add(group);}},
    isSealed(group){validate(group);return sealed.has(group);},
    async drain(groups){
      const selected=new Set(groupsOf(groups));for(const group of selected)validate(group);
      for(;;){
        const records=[...active].filter(record=>selected.has(record.group));
        if(!records.length)break;
        await Promise.all(records.map(record=>record.completion));
      }
      if([...selected].some(group=>failed.has(group)))throw failure('PROCESS_DRAIN_UNCONFIRMED');
    },
    recordFailure({group}){validate(group);failed.add(group);},
    stats(){return {active:active.size,sealed:GROUPS.filter(group=>sealed.has(group)),failed:GROUPS.filter(group=>failed.has(group))};},
  };
  return Object.freeze(lifecycle);
}

export const processLifecycle=createProcessLifecycle();
export const trackProcessOperation=(name,work)=>processLifecycle.runOperation(name,work);
installSolanaRpcOperationTracker(trackProcessOperation);
