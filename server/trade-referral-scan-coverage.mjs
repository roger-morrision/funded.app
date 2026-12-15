import {allocationAuditHash} from './allocation-audit-hash.mjs';

export function completePrivateTradeScan(quote,scan){
 return scan?.status==='complete'&&scan.quoteId===quote.id&&scan.quoteHash===allocationAuditHash(quote)
  &&scan.generationIdentityDigest===quote.generationBinding?.generationIdentityDigest
  &&Number.isSafeInteger(quote.nativePreparationSlot)&&Number.isSafeInteger(scan.cutoffSlot)&&scan.cutoffSlot>quote.nativePreparationSlot
  &&Number.isSafeInteger(scan.firstAvailableBlock)&&scan.firstAvailableBlock>=0&&scan.firstAvailableBlock<=quote.nativePreparationSlot
  &&Number.isSafeInteger(scan.throughBlockTime)&&scan.throughBlockTime>Math.ceil(Date.parse(quote.expiresAt)/1000)
  &&scan.endAfterPage===true&&Array.isArray(scan.pending)&&scan.pending.length===0
  &&Number.isSafeInteger(scan.pages)&&scan.pages>0&&scan.pages<=100;
}
