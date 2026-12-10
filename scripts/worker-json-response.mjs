export async function workerJsonResponse(response,path){
 const data=await response.json().catch(error=>{if(response.ok)throw error;return null;});
 if(!response.ok){
  const detail=String(data?.error||'request failed').replace(/https?:\/\/[^\s"']+/g,'[provider]').slice(0,160);
  throw Object.assign(new Error(`${path}: ${response.status} ${detail}`),{status:response.status});
 }
 return data;
}
