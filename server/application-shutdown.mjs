export const APPLICATION_SHUTDOWN_ROLES=Object.freeze(['shareCleanup','financialWorkers','launchEmails','migrationEmails','market','status','discovery','tokenCache','productMetrics','qaSourceFence']);

export function requireApplicationShutdown({services,store}){
  if(!services||typeof store?.close!=='function'||Object.keys(services).length!==APPLICATION_SHUTDOWN_ROLES.length)throw new TypeError('Complete named application shutdown services and core store closure required.');
  const controllers=APPLICATION_SHUTDOWN_ROLES.map(name=>services[name]);
  if(controllers.some(controller=>!controller||typeof controller.stop!=='function'||typeof controller.drain!=='function'))throw new TypeError('Complete named application shutdown services required.');
  return Object.freeze(controllers);
}
