import test from 'node:test';
import assert from 'node:assert/strict';
import * as journal from '../launch-journal.js';

function fixture(){
  const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  journal.recordLaunchEvent('testing-six',{cluster:'devnet',payer:'fixture-wallet',mint:'fixture-mint',
    state:'confirmed',step:'launch',signature:'original-launch'},storage);
  const row=journal.recordLaunchEvent('testing-six',{state:'unknown',step:'developer-buy',signature:'original-buy'},storage);
  return {storage,values,row};
}

test('ignoring a launch reminder preserves the exact original journal and pending developer-buy receipt',()=>{
  const f=fixture(),original=f.storage.getItem(journal.JOURNAL_KEY);
  assert.equal(journal.isLaunchReminderDismissed(f.row,f.storage),false);
  journal.dismissLaunchReminder(f.row,f.storage);
  assert.equal(journal.isLaunchReminderDismissed(f.row,f.storage),true);
  assert.equal(f.storage.getItem(journal.JOURNAL_KEY),original);
  const saved=journal.readLaunchJournal(f.storage)[0];
  assert.deepEqual(journal.pendingLaunchReceipts(saved).map(event=>event.signature),['original-buy']);
  assert.match(journal.journalRecovery(saved),/original-buy.*registration does not settle a pending developer buy/);
});

test('ignored launch reminders are scoped to their wallet cluster draft and receipt revision',()=>{
  const f=fixture();journal.dismissLaunchReminder(f.row,f.storage);
  for(const changed of [{payer:'another-wallet'},{cluster:'mainnet-beta'},{id:'another-draft'},
    {signature:'new-original-buy'},{state:'confirmed'},{updatedAt:'a-new-revision'},
    {events:[...f.row.events,{step:'developer-buy',state:'confirmed',signature:'original-buy'}]}]){
    assert.equal(journal.isLaunchReminderDismissed({...f.row,...changed},f.storage),false);
  }
  assert.equal(journal.isLaunchReminderDismissed(f.row,f.storage),true);
});

test('corrupt unavailable and unretained reminder preferences leave the launch reminder visible',()=>{
  const f=fixture(),original=f.storage.getItem(journal.JOURNAL_KEY);
  journal.dismissLaunchReminder(f.row,f.storage);
  for(const key of f.values.keys())if(key!==journal.JOURNAL_KEY)f.values.set(key,'corrupt preference');
  assert.equal(journal.isLaunchReminderDismissed(f.row,f.storage),false);
  for(const storage of [{getItem:()=>{throw Error('Read unavailable');},setItem:()=>{}},
    {getItem:()=>null,setItem:()=>{throw Error('Write unavailable');}},
    {getItem:()=>null,setItem:()=>{}}]){
    assert.equal(journal.isLaunchReminderDismissed(f.row,storage),false);
    assert.throws(()=>journal.dismissLaunchReminder(f.row,storage),/could not be hidden/);
  }
  assert.equal(f.storage.getItem(journal.JOURNAL_KEY),original);
});
