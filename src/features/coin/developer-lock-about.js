import {developerLockDisplay} from '../portfolio/developer-lock-display.js';

// About tab card: when the developer's initial buy unlocks for a verified launch.
const formatTime=date=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(date);

export function developerLockAboutText(lock,now=Date.now()){
  if(!lock)return null;
  if(lock.status==='not-selected'&&lock.verified)return {label:'Developer token lock',value:'No developer buy at launch, so no tokens are locked.'};
  const info=developerLockDisplay(lock,now);
  if(!info.deadline)return null;
  const when=formatTime(info.deadline),amount=info.amount?`${info.amount} tokens`:'Developer tokens';
  if(!lock.verified)return {label:'Developer token lock',value:`Unlock time ${when}. Live escrow check unavailable.`,deadline:info.deadline};
  if(lock.status==='released')return {label:'Developer tokens released',value:`${amount} unlocked ${when} and were sent to the creator wallet.`,deadline:info.deadline};
  if(lock.status==='claimable')return {label:'Developer tokens unlocked',value:`${amount} unlocked ${when}. ${info.state}.`,deadline:info.deadline};
  const left=/^\d+h \d+m$/.test(info.remaining)?` (${info.remaining} left)`:'';
  return {label:'Developer tokens locked',value:`${amount} locked until ${when}${left}.`,deadline:info.deadline};
}

export function createDeveloperLockAbout({document=globalThis.document}={}){
  let card=null;
  function ensure(){
    if(card?.isConnected)return card;
    const anchor=document.querySelector('#coin-fee-route')||document.querySelector('#coin-description');
    if(!anchor)return null;
    card=document.createElement('div');card.id='coin-developer-lock';card.className='coin-developer-lock';card.hidden=true;
    card.append(Object.assign(document.createElement('span'),{className:'coin-developer-lock-label'}),
      Object.assign(document.createElement('strong'),{className:'coin-developer-lock-value'}));
    anchor.after(card);return card;
  }
  function render(lock){
    const content=developerLockAboutText(lock),box=content?ensure():card;
    if(!box)return;
    box.hidden=!content;if(!content)return;
    box.firstChild.textContent=content.label;
    const value=box.lastChild;value.textContent=content.value;
    if(content.deadline)value.title=content.deadline.toISOString();else value.removeAttribute('title');
  }
  return {render,hide:()=>{if(card)card.hidden=true;}};
}
