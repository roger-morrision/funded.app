// QA only: retain the fixed synthetic public market readers while exercising
// real loopback peer HTTP in a Docker container with networking disabled.
const nativeFetch=globalThis.fetch;
await import('./custody-native-agency-market-preload.mjs');
const marketFetch=globalThis.fetch;
globalThis.fetch=(url,options)=>{
 const target=new URL(String(url));
 if(target.protocol==='http:'&&target.hostname==='127.0.0.1'&&!target.username&&!target.password&&!target.search&&!target.hash&&['/price/contributions/sign','/price/contributions/recover'].includes(target.pathname))return nativeFetch(url,options);
 return marketFetch(url,options);
};
