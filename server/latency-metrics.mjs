const bounds=[5,10,25,50,100,250,500,1000,2500,5000,15000,30000,90000];
export function createLatencyMetrics(){
  const rows=new Map();
  return {
    observe(name,ms){
      if(!Number.isFinite(ms)||ms<0)return;
      let row=rows.get(name);
      if(!row){if(rows.size>=100)return;row={count:0,totalMs:0,maxMs:0,buckets:Array(bounds.length+1).fill(0)};rows.set(name,row);}
      row.count++;row.totalMs+=ms;row.maxMs=Math.max(row.maxMs,ms);
      const index=bounds.findIndex(limit=>ms<=limit);row.buckets[index<0?bounds.length:index]++;
    },
    snapshot(){return Object.fromEntries([...rows].map(([name,row])=>{
      const percentile=p=>{let count=0;for(let i=0;i<row.buckets.length;i++){count+=row.buckets[i];if(count>=Math.ceil(row.count*p))return bounds[i]??row.maxMs;}};
      return [name,{count:row.count,meanMs:Math.round(row.totalMs/row.count),maxMs:Math.round(row.maxMs),p50Ms:percentile(.5),p95Ms:percentile(.95)}];
    }));},
  };
}
