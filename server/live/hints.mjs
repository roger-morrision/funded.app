import {tokenTopicPaths} from '../../src/lib/live-topics.js';

// Price hints get a shorter first wait. The hub still paces repeated price
// reads; history/analytics retain their existing coalescing and provider budget.
export function createLiveHintScheduler({hub,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  const fast=new Map(),regular=new Map();let fastTimer=null,regularTimer=null,stopped=false;
  const flush=rows=>{for(const [path,at]of rows)hub.refreshDemanded(path,at);rows.clear();};
  return {
    invalidate(mint){
      if(stopped)return;
      const at=now();
      for(const path of tokenTopicPaths(mint))(path.endsWith('/onchain')?fast:regular).set(path,at);
      for(const path of ['/api/leaderboard/traders','/api/leaderboard/traders?window=24h','/api/leaderboard/traders?window=today','/api/analytics/summary','/api/buyback/status'])regular.set(path,at);
      if(fast.size&&fastTimer===null)fastTimer=setTimer(()=>{fastTimer=null;flush(fast);},50);
      if(regularTimer===null)regularTimer=setTimer(()=>{regularTimer=null;flush(regular);},250);
    },
    stop(){stopped=true;if(fastTimer!==null)clearTimer(fastTimer);if(regularTimer!==null)clearTimer(regularTimer);fast.clear();regular.clear();fastTimer=regularTimer=null;}
  };
}
