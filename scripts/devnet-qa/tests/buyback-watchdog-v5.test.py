import copy, importlib.util, pathlib, unittest
P=pathlib.Path(__file__).resolve().parents[1]/'transport'/'buyback-watchdog-v5.py'
spec=importlib.util.spec_from_file_location('watchdog_v5',P);w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
class Host:
 def __init__(self):self.time=1000.;self.log=[];self.held=set();self.timers={};self.lease=None;self.owner=None;self.fail_pause=None;self.wrong_role=None;self.fenced=False;self.reserving=False
 def now(self):return self.time
 def monotonic(self):return self.time
 def audit(self,r):self.log.append(('audit',));assert self.wrong_role is None
 def persist(self,v):self.log.append(('persist',));assert self.lease is None or self.lease==v;self.lease=copy.deepcopy(v)
 def retained(self,v):assert self.lease is None or self.lease==v;return self.lease is not None
 def owned(self,v):return self.owner==v
 def owner_exists(self):return self.owner is not None
 def claim(self,v):assert self.owner is None,'Another host case owns these exact roles.';self.owner=copy.deepcopy(v);self.log.append(('claim',))
 def clear_owner(self,v):assert self.owned(v);self.owner=None;self.log.append(('clear-owner',))
 def timer_arm(self,unit,identity,deadline):self.log.append(('timer',identity,deadline));self.timers[unit]=True
 def timer_active(self,unit):return self.timers.get(unit,False)
 def pause(self,role):self.log.append(('pause',role['id']));self.held.add(role['id']);assert self.fail_pause!=role['service']
 def role(self,role,paused,release=False):self.log.append(('role',role['id'],paused));assert role['id']!=self.wrong_role;assert (role['id']in self.held)==paused
 def unpause(self,role):self.log.append(('unpause',role['id']));self.held.discard(role['id'])
 def timer_cancel(self,unit):self.log.append(('cancel',unit));self.timers[unit]=False
 def reservation_receipt(self,r,lease):
  self.log.append(('metadata','reserve'));self.reserving=True;return {'coordinationOnly':True}

def review():
 d={'version':1,'cluster':'devnet','caseId':'1'*16,'mint':w.MINT,'build':'2'*40,'image':'sha256:'+'3'*64,'appId':'4'*64,'leaseId':'5'*32,'leaseDigest':'6'*64,'issuedAt':w.iso(1000),'deadlineAt':w.iso(1285),'caps':copy.deepcopy(w.CAPS),'deployment':{'cluster':'devnet','genesisHash':'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','programId':'11111111111111111111111111111111','programDataSha256':'c'*64,'authority':'11111111111111111111111111111111','keeper':'3nA4cRAKSXBupbRQ9gcktV7VkDL1E2Wn48VpjXMkp7Bm','rewardFilePathSha256':'d'*64},'roles':[{'service':name,'id':str(i)*64,'image':'sha256:'+'3'*64,'command':cmd}for i,(name,cmd)in enumerate(w.COMMANDS.items(),7)]}
 r={'descriptor':d,'fenceManifestHash':'a'*64,'sourcePins':{p:'b'*64 for p in w.REQUIRED_PINS},'rootGo':d['build']+':120000000:5000000:5000:3000000000:285','helperHashes':{p:'0'*64 for p in w.HELPERS}};r['helperHashes']['buyback-watchdog-v5.py']=w.hashlib.sha256(P.read_bytes()).hexdigest();r['codeGo']=w.code_go(r);return r
class WatchdogTest(unittest.TestCase):
 def test_new_arm_never_unpauses_preexisting_other_case_or_claim_race(self):
  for race in [False,True]:
   h=Host();r=review();other=review();other['descriptor']['caseId']='9'*16;other['descriptor']['leaseId']='a'*32;other['codeGo']=w.code_go(other);original=w.lease_for(other)
   if race:
    def claim(v):h.owner=original;h.held={x['id']for x in r['descriptor']['roles']};raise AssertionError('Another owner won')
    h.claim=claim
   else:h.owner=original;h.held={x['id']for x in r['descriptor']['roles']}
   with self.assertRaises(Exception):w.arm(h,r)
   self.assertEqual(h.owner,original);self.assertEqual(h.held,{x['id']for x in r['descriptor']['roles']});self.assertFalse(any(x[0]in{'unpause','timer','cancel'}for x in h.log))
 def test_release_another_case_with_same_role_ids_is_refused_without_touching_timers(self):
  h=Host();r=review();lease=w.arm(h,r);other=review();other['descriptor']['caseId']='9'*16;other['descriptor']['leaseId']='a'*32;other['codeGo']=w.code_go(other);before=list(h.log)
  with self.assertRaises(Exception):w.release(h,other,w.lease_for(other))
  self.assertEqual(h.owner,lease);self.assertFalse(any(x[0]in{'unpause','cancel'}for x in h.log[len(before):]))
 def test_same_active_run_arm_is_idempotent_without_rearming_repausing_or_later_deadline(self):
  h=Host();r=review();lease=w.arm(h,r);h.time=1002;before=list(h.log);again=w.arm(h,r);self.assertEqual(again,lease);new=h.log[len(before):];self.assertFalse(any(x[0]in{'pause','unpause','timer','cancel','persist'}for x in new));self.assertTrue(h.reserving)
 def test_both_independent_timers_precede_first_pause_and_exact_original_deadline(self):
  h=Host();r=review();lease=w.arm(h,r);pauses=[i for i,x in enumerate(h.log)if x[0]=='pause'];timers=[i for i,x in enumerate(h.log)if x[0]=='timer'];self.assertEqual(len(timers),2);self.assertLess(max(timers),min(pauses));self.assertEqual({x[2]for x in h.log if x[0]=='timer'},{1285});self.assertEqual(lease['deadlineAt'],r['descriptor']['deadlineAt']);self.assertTrue(h.reserving)
 def test_partial_pause_and_fence_failure_release_every_exact_role_without_timer_cancellation_before_observation(self):
  h=Host();r=review();h.fail_pause='fee-collector'
  with self.assertRaises(Exception):w.arm(h,r)
  self.assertEqual(h.held,set());self.assertEqual({x[1]for x in h.log if x[0]=='unpause'},{x['id']for x in r['descriptor']['roles']})
 def test_wrong_role_or_mutable_deadline_refuses_before_pause_and_no_agency_role_allowed(self):
  for change in [lambda r:r['descriptor']['roles'][1].update(service='agency-worker'),lambda r:r['descriptor'].update(deadlineAt=w.iso(1286)),lambda r:r.update(codeGo='wrong')]:
   h=Host();r=review();change(r)
   with self.assertRaises(Exception):w.arm(h,r)
   self.assertFalse(any(x[0]=='pause'for x in h.log))
 def test_release_checks_each_owned_role_and_never_touches_replacement_or_another_case(self):
  h=Host();r=review();lease=w.arm(h,r);h.wrong_role=r['descriptor']['roles'][0]['id'];result=w.release(h,r,lease);self.assertFalse(result['released']);self.assertNotIn(r['descriptor']['roles'][1]['id'],h.held);self.assertTrue(h.timers[lease['timers'][0]['unit']]);self.assertFalse(h.timers[lease['timers'][1]['unit']]);bad=copy.deepcopy(lease);bad['leaseId']='f'*32
  with self.assertRaises(Exception):w.release(h,r,bad)
 def test_same_run_cannot_extend_or_verify_after_final_signing_reserve(self):
  h=Host();r=review();lease=w.arm(h,r);h.fenced=True;h.time=1256
  with self.assertRaises(Exception):w.verify(h,r,lease)
  self.assertEqual(lease['deadlineAt'],w.iso(1285));result=w.release(h,r,lease);self.assertTrue(result['released']);self.assertEqual(h.held,set())
 def test_duplicate_exact_release_is_readonly_and_cannot_touch_a_new_owner(self):
  h=Host();r=review();lease=w.arm(h,r);self.assertTrue(w.release(h,r,lease)['released']);before=list(h.log);self.assertTrue(w.release(h,r,lease)['released']);self.assertFalse(any(x[0]in{'unpause','cancel','clear-owner'}for x in h.log[len(before):]));h.owner={'another':'run'}
  with self.assertRaises(Exception):w.release(h,r,lease)
 def test_reserve_linearizes_after_both_timers_but_before_any_pause_without_expensive_composite(self):
  h=Host();r=review();lease=w.arm(h,r);log=h.log;reserve=log.index(('metadata','reserve'));self.assertLess(max(i for i,x in enumerate(log)if x[0]=='timer'),reserve);self.assertLess(reserve,min(i for i,x in enumerate(log)if x[0]=='pause'));self.assertFalse(any(x[0]=='fence'for x in log));self.assertFalse(h.fenced);self.assertTrue(w.verify_reserved(h,r,lease)['bothWorkersPaused'])
 def test_composite_is_separate_and_never_resets_original_timers_or_admits_finance(self):
  h=Host();r=review();lease=w.arm(h,r);h.time+=31;before=list(h.log)
  self.assertFalse(w.verify(h,r,lease)['sourceStatusVerified'])
  h.fenced=True;self.assertTrue(w.verify(h,r,lease)['checked']);self.assertEqual(lease['deadlineAt'],w.iso(1285));self.assertFalse(any(v[0]in{'timer','pause','persist'}for v in h.log[len(before):]))
 def test_slow_reserve_and_partial_reserve_failure_restore_both_exact_roles(self):
  h=Host();r=review();original=h.reservation_receipt
  def slow(review,lease):
   out=original(review,lease);h.time+=9.001;return out
  h.reservation_receipt=slow
  with self.assertRaises(Exception):w.arm(h,r)
  self.assertEqual(h.held,set());self.assertIsNone(h.owner);self.assertFalse(any(h.timers.values()))
 def test_exact_source_closure_keeps_all_B6_critical_paths_plus_inherited_boundary_and_rejects_omissions_or_extras(self):
  fixture=pathlib.Path(__file__).resolve().parents[3]/'tests/helpers/qa-root-required-sources.json'
  fixed=set(w.json.loads(fixture.read_text()))
  self.assertEqual(set(w.REQUIRED_PINS),fixed|{'server/devnet-qa-source-v3-boundary.mjs'});self.assertEqual(len(w.REQUIRED_PINS),47)
  for extra in [False,True]:
   r=review()
   if extra:r['sourcePins']['server/optional.mjs']='c'*64
   else:del r['sourcePins'][w.REQUIRED_PINS[0]]
   r['codeGo']=w.code_go(r)
   with self.assertRaises(Exception):w.validate(r)
if __name__=='__main__':unittest.main()
