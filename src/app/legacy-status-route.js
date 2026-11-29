// Old status links must not guess an operator's private route on Mainnet.
// Keep the existing Devnet default and explicitly configured destinations.
export function legacyStatusRedirect({cluster,adminPagePath}={}){
  const configured=String(adminPagePath||'').replace(/^\/+|\/+$/g,'');
  if(configured)return `/${configured}#admin-service-status`;
  return cluster==='devnet'?'/admin#admin-service-status':'/#docs';
}
