import assert from 'node:assert/strict';
import {requireDevnetResetPreview} from './devnet-reset-preview.mjs';
import {assertDevnetGenerationRuntimeMode,validateDevnetGenerationSelection,validateDevnetGenerationCustodyAPISelection} from './devnet-generation-policy.mjs';

// Mode selection precedes local environment loading; loading cannot select a
// different process role. Effective configuration is pinned separately.
export function captureDevnetAppSelection(env=process.env){
 assertDevnetGenerationRuntimeMode({env});
 return Object.freeze({resetPreview:requireDevnetResetPreview(env),generationSelected:validateDevnetGenerationSelection(env),custodyAPI:validateDevnetGenerationCustodyAPISelection(env)});
}
export function assertDevnetAppSelectionCurrent(selection,env=process.env){
 const actual=captureDevnetAppSelection(env);
 assert(['resetPreview','generationSelected','custodyAPI'].every(name=>selection[name]===actual[name]),'Devnet app mode must be explicitly selected before environment loading.');
}
