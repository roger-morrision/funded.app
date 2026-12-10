from pathlib import Path
import importlib.util,unittest
P=Path(__file__).resolve().parent/'buyback-watchdog-v5.test.py';s=importlib.util.spec_from_file_location('reviewed_host_tests',P);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class DeadlineChecks(unittest.TestCase):
 def test_expired_arm_budget_does_not_begin_reservation_after_slow_timer_proof(self):
  h=m.Host();r=m.review();original=h.timer_arm;count=[0]
  def slow(unit,identity,deadline):
   original(unit,identity,deadline);count[0]+=1
   if count[0]==2:h.time+=9.001
  h.timer_arm=slow
  with self.assertRaises(Exception):m.w.arm(h,r)
  self.assertFalse(any(row[0]=='metadata'for row in h.log),'reservation request starts after original nine-second arm budget')
 def test_expired_arm_budget_does_not_pause_after_slow_pre_pause_identity_read(self):
  h=m.Host();r=m.review();original=h.role;advanced=[False];pauses=[];pause=h.pause
  def role(value,paused,release=False):
   original(value,paused,release)
   if h.reserving and not paused and not release and not advanced[0]:h.time+=9.001;advanced[0]=True
  def observed_pause(value):pauses.append(h.time-1000);pause(value)
  h.role=role;h.pause=observed_pause
  with self.assertRaises(Exception):m.w.arm(h,r)
  self.assertEqual(pauses,[],'pause starts after original nine-second arm budget')

 def test_second_role_gets_its_own_same_anchor_check_and_first_role_is_restored_without_rearm(self):
  h=m.Host();r=m.review();original=h.role
  def role(value,paused,release=False):
   original(value,paused,release)
   if h.reserving and value['service']=='fee-collector'and not paused and not release:h.time=1009.
  h.role=role
  with self.assertRaises(Exception):m.w.arm(h,r)
  self.assertEqual([v[1]for v in h.log if v[0]=='pause'],[r['descriptor']['roles'][0]['id']]);self.assertEqual(h.held,set());self.assertEqual(len([v for v in h.log if v[0]=='timer']),2);self.assertEqual({v[2]for v in h.log if v[0]=='timer'},{1285});self.assertEqual(len([v for v in h.log if v[0]=='metadata']),1)
if __name__=='__main__':unittest.main()
