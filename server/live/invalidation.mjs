import {EventEmitter} from 'node:events';
// Display refresh hints only. Listeners must never treat these as payment proof.
const events=new EventEmitter();
export function publishLiveTrade(mint,freshness){for(const listener of events.listeners('trade')){try{listener(mint,freshness);}catch{/* Display observers cannot fail a committed trade. */}}}
export function onLiveTrade(listener){events.on('trade',listener);return()=>events.off('trade',listener);}
