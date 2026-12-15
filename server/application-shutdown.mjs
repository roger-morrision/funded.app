export const APPLICATION_SHUTDOWN_ROLES=Object.freeze(['shareCleanup','financialWorkers','launchEmails','migrationEmails','market','status','discovery','tokenCache','productMetrics','qaSourceFence']);

export function requireApplicationShutdown({services,store}){
  const roles=[...APPLICATION_SHUTDOWN_ROLES,...['walletReferralClient','custodyClient','mainnetLaunch'].filter(name=>services&&Object.hasOwn(services,name))];
  if(!services||typeof store?.close!=='function'||Object.keys(services).length!==roles.length||Object.keys(services).some(name=>!roles.includes(name)))throw new TypeError('Complete named application shutdown services and core store closure required.');
  const controllers=roles.map(name=>services[name]);
  if(Object.hasOwn(services,'mainnetLaunch')&&typeof services.mainnetLaunch?.close!=='function')throw new TypeError('Mainnet launch database closure required.');
  if(controllers.some(controller=>!controller||typeof controller.stop!=='function'||typeof controller.drain!=='function'))throw new TypeError('Complete named application shutdown services required.');
  return Object.freeze(controllers);
}
