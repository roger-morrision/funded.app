import test from 'node:test';
import assert from 'node:assert/strict';
import {claimStageReporting,claimStageLabel,reportClaimStage,trackClaimStage} from '../src/features/shared/claim-stage.js';

test('a claim button names each claim stage, then stops following them',async()=>{
 const button={textContent:'Claim',isConnected:true};
 const stop=trackClaimStage(button,{format:label=>`${label} (1 of 2)`});
 assert.equal(button.textContent,'Preparing claim… (1 of 2)');
 const signIn={ready:()=>false,ensure:async()=>{assert.equal(button.textContent,'Sign in with wallet… (1 of 2)');return true;}};
 const stages=claimStageReporting({walletSignIn:signIn},{interactive:true});
 assert.equal(await stages.ensureSession({address:'W'}),true);
 assert.equal(button.textContent,'Preparing claim… (1 of 2)');
 stages.signer.onApprovalRequested();assert.equal(button.textContent,'Approve in wallet… (1 of 2)');
 stages.signer.onSigned([],[]);assert.equal(button.textContent,'Sending payment… (1 of 2)');
 reportClaimStage('verifying');assert.equal(button.textContent,'Confirming payment… (1 of 2)');
 stop();reportClaimStage('awaiting-wallet');
 assert.equal(button.textContent,'Confirming payment… (1 of 2)');
 assert.equal(claimStageLabel(null),'Claiming…');
});
test('no sign-in stage is shown when the claim cannot ask for one',async()=>{
 const button={textContent:'Claim',isConnected:true},stop=trackClaimStage(button);
 const stages=claimStageReporting({walletSignIn:{ready:()=>false,ensure:async()=>false}});
 await stages.ensureSession({address:'W'});
 assert.equal(button.textContent,'Preparing claim…');stop();
});
