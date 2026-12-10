"""Actual production protocol classes with fake SSH/files only. No auth/PG/native proof."""
import copy,hashlib,importlib.util,io,json,pathlib,shlex,threading,time,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1];P=ROOT/'transport'/'watchdog-session-v5.py';s=importlib.util.spec_from_file_location('source_session_v5',P);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);w=m.w
class Channel:
 def __init__(self):self.closed=False
 def close(self):self.closed=True
 def shutdown_write(self):pass
 def recv_exit_status(self):return 0
class Out:
 def __init__(self,rows=(),raw=b''):self.channel=Channel();self.rows=list(rows);self.raw=raw
 def readline(self,limit):assert limit in{128001,80000001};return w.encoded(self.rows.pop(0))+'\n'if self.rows else ''
 def read(self,limit):return self.raw[:limit]
class Input:
 def __init__(self,channel,write):self.channel=channel;self.writer=write
 def write(self,v):self.writer(json.loads(v))
 def flush(self):pass
class Client:
 def __init__(self,review,binding,wrong=None):self.review=review;self.binding=binding;self.wrong=wrong;self.closed=0;self.calls=[];self.meta_writes=[];self.host_acks=[];self.audits=0
 def close(self):self.closed+=1
 def exec_command(self,command,timeout):
  self.calls.append(command)
  if command.startswith('docker exec'):
   role=shlex.split(command)[-1];ready={'version':1,'type':'ready','role':role,'pid':101 if role==m.META else 102,'applicationImports':0}
   if role==m.PARENT:ready['children']=[{'version':1,'type':'ready','role':r,'pid':i,'applicationImports':0}for i,r in enumerate(m.CHILDREN,103)]
   out=Out([ready]);err=Out()
   def write(v):
    if v['type']=='bind':out.rows.append({'version':1,'role':role,'type':'bound','caseId':v['caseId'],'manifestHash':v['manifestHash'],'identityHash':v['identityHash'],'applicationImports':0})
    elif v['type']=='activate':out.rows.extend([{'version':1,'role':role,'type':'activated','applicationImports':1},{'version':1,'role':role,'type':'metadata-ready',**self.binding,'financialSignatures':0,'transactionsSubmitted':0}])
    elif v['type']=='metadata':
     self.meta_writes.append(v);d=self.review['descriptor'];r={'version':4,'reservationId':'e'*32,'caseId':d['caseId'],'mint':d['mint'],'manifestHash':self.review['fenceManifestHash'],'revision':1,'financialStateHash':'f'*64,'issuedAt':d['issuedAt'],'deadlineAt':d['deadlineAt'],'deployment':d['deployment']};value={'status':'reserving','reservation':r}if v['action']=='reserve'else{'status':'active','caseId':d['caseId']};reply={'version':1,'role':role,'type':'metadata-result','id':v['id'],'action':v['action'],**self.binding,'ok':True,'value':value}
     if self.wrong=='identity':reply['identityHash']='9'*64
     elif self.wrong=='boolean':reply={'reservationReady':True}
     elif self.wrong=='source':r['manifestHash']='9'*64
     elif self.wrong=='eof':return
     out.rows.append(reply)
    else:raise AssertionError('Unexpected request')
   return Input(out.channel,write),out,err
  body=shlex.split(command)[-1]
  if "print('CHECKED'"in body:self.audits+=1;compile(body,'readonly-audit','exec');out=Out(raw=b'CHECKED');return Input(out.channel,lambda v:None),out,Out()
  if 'V=arm('in body:
   lease=w.lease_for(self.review);event={'event':'timers-ready-for-reservation','challenge':'a'*64,'lease':lease,'leaseHash':w.digest(lease),'manifestHash':self.review['fenceManifestHash']};out=Out([event]);err=Out()
   def ack(v):
    self.host_acks.append(v);assert v['type']=='metadata-reserved'and v['challenge']==event['challenge'];out.rows.append({'hostResult':lease})
    if self.wrong=='duplicate-event':out.rows.insert(0,event)
   return Input(out.channel,ack),out,err
  out=Out([{'hostResult':{'released':True,'sourceClosureVerified':False}}]);return Input(out.channel,lambda v:None),out,Out()
def facts():
 image='sha256:'+'3'*64;roles=[{'service':n,'id':str(i)*64,'image':image,'command':c}for i,(n,c)in enumerate(w.COMMANDS.items(),7)];helpers={p:hashlib.sha256((ROOT/'transport'/p).read_bytes()).hexdigest()for p in w.HELPERS};target={'version':5,'cluster':'devnet','build':'2'*40,'image':image,'appId':'4'*64,'roles':roles,'sourcePins':{p:'b'*64 for p in w.REQUIRED_PINS},'helperHashes':helpers,'controlCodeGoSha256':'c'*64}
 d={'version':1,'cluster':'devnet','caseId':'1'*16,'mint':w.MINT,'build':target['build'],'image':image,'appId':target['appId'],'leaseId':'5'*32,'leaseDigest':'6'*64,'issuedAt':w.iso(time.time()),'deadlineAt':None,'caps':copy.deepcopy(w.CAPS),'roles':roles,'deployment':{'cluster':'devnet','genesisHash':'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG','programId':'11111111111111111111111111111111','programDataSha256':'d'*64,'authority':'11111111111111111111111111111111','keeper':'3nA4cRAKSXBupbRQ9gcktV7VkDL1E2Wn48VpjXMkp7Bm','rewardFilePathSha256':'e'*64}};d['deadlineAt']=w.iso(w.epoch(d['issuedAt'])+285);r={'descriptor':d,'fenceManifestHash':'a'*64,'sourcePins':target['sourcePins'],'rootGo':d['build']+':120000000:5000000:5000:3000000000:285','helperHashes':helpers};r['codeGo']=w.code_go(r);b={'caseId':d['caseId'],'manifestHash':r['fenceManifestHash'],'identityHash':'b'*64,'bootId':'c'*64};return target,r,b
class Tests(unittest.TestCase):
 def setup_stage(self,wrong=None):
  t,r,b=facts();client=Client(r,b,wrong);rows=[];connects=[]
  def connect():connects.append(1);return client
  stage=m.StageSession(connect,lambda line:rows.append(json.loads(line)));counter=[0]
  def request(action,parameters=None):counter[0]+=1;stage.submit({'id':counter[0],'target':copy.deepcopy(t),'codeGo':m.target_go(t),'action':action,'parameters':parameters or{}}).result(timeout=5);return rows[-1]
  return t,r,b,client,rows,connects,stage,request
 def ready(self,request,r,b):
  self.assertTrue(request('prestart')['ok']);self.assertTrue(request('bind',{'review':r,'binding':b})['ok']);self.assertTrue(request('activate-metadata')['ok'])
 def test_one_ssh_two_initial_nodes_exact_private_metadata_receipt_then_original_host_arm(self):
  t,r,b,c,rows,connects,stage,request=self.setup_stage()
  try:self.ready(request,r,b);reply=request('arm');self.assertTrue(reply['ok']);self.assertEqual(reply['value'],w.lease_for(r));self.assertEqual(connects,[1]);self.assertEqual(len([v for v in c.calls if v.startswith('docker exec')]),2);self.assertEqual([v['action']for v in c.meta_writes],['reserve']);self.assertEqual(len(c.host_acks),1);self.assertEqual(c.host_acks[0]['metadataResponse']['identityHash'],b['identityHash']);self.assertEqual(c.audits,4)
  finally:stage.close()
 def test_bad_metadata_identity_source_boolean_or_eof_emits_no_private_host_ack_and_never_reconnects(self):
  for wrong in ['identity','source','boolean','eof']:
   t,r,b,c,rows,connects,stage,request=self.setup_stage(wrong)
   try:self.ready(request,r,b);self.assertFalse(request('arm')['ok']);self.assertEqual(c.host_acks,[]);self.assertEqual(c.closed,1);self.assertEqual(connects,[1]);self.assertTrue(stage.failed)
   finally:stage.close()
 def test_duplicate_host_challenge_refuses_after_only_one_source_reservation_without_replay(self):
  t,r,b,c,rows,connects,stage,request=self.setup_stage('duplicate-event')
  try:self.ready(request,r,b);self.assertFalse(request('arm')['ok']);self.assertEqual(len(c.meta_writes),1);self.assertEqual(len(c.host_acks),1);self.assertEqual(connects,[1])
  finally:stage.close()
 def test_no_caller_ready_boolean_unknown_action_changed_context_or_repeat_arm(self):
  for action,parameters in [('arm',{'reservationReady':True}),('whatever',{})]:
   t,r,b,c,rows,connects,stage,request=self.setup_stage()
   try:
    with self.assertRaises(Exception):request(action,parameters)
    self.assertEqual(connects,[]);self.assertTrue(stage.failed)
    with self.assertRaises(Exception):request('prestart')
    self.assertEqual(connects,[])
   finally:stage.close()
  t,r,b,c,rows,connects,stage,request=self.setup_stage()
  try:self.ready(request,r,b);self.assertTrue(request('arm')['ok']);self.assertFalse(request('arm')['ok']);self.assertEqual(len(c.host_acks),1)
  finally:stage.close()
 def test_eof_close_is_own_once_and_default_has_no_connect(self):
  t,r,b,c,rows,connects,stage,request=self.setup_stage();self.assertEqual(connects,[]);self.assertEqual(stage.slots,{});stage.close();stage.close();self.assertEqual(c.closed,0)
 def test_immediate_successor_cannot_be_erased_by_prior_completion_accounting(self):
  t,r,b,c,rows,connects,stage,request=self.setup_stage();self.ready(request,r,b);self.assertTrue(request('arm')['ok']);self.assertTrue(request('collect')['ok']);self.assertTrue(request('promote')['ok']);self.assertEqual(stage.pending,0);self.assertFalse(stage.busy);stage.close()
 def test_caller_can_dispose_input_after_submit_without_mutating_pending_fixed_request(self):
  t,r,b=facts();client=Client(r,b);entered=threading.Event();release=threading.Event();rows=[]
  def connect():entered.set();self.assertTrue(release.wait(2));return client
  stage=m.StageSession(connect,lambda row:rows.append(json.loads(row)));frame={'id':1,'target':copy.deepcopy(t),'codeGo':m.target_go(t),'action':'prestart','parameters':{}}
  try:future=stage.submit(frame);self.assertTrue(entered.wait(2));frame.clear();release.set();future.result(timeout=3);self.assertTrue(rows[-1]['ok']);self.assertEqual(len(stage.slots),2)
  finally:release.set();stage.close()
 def test_another_fixed_target_or_duplicate_id_poison_existing_slots_without_reconnect(self):
  for changed in [True,False]:
   t,r,b,c,rows,connects,stage,request=self.setup_stage()
   try:
    self.assertTrue(request('prestart')['ok']);other=copy.deepcopy(t)
    if changed:other['build']='9'*40
    frame={'id':2 if changed else 1,'target':other,'codeGo':m.target_go(other),'action':'prestart','parameters':{}}
    with self.assertRaises(Exception):stage.submit(frame)
    self.assertTrue(stage.failed);self.assertEqual(connects,[1]);self.assertEqual(c.closed,1);self.assertTrue(all(v.closed for v in stage.slots.values()))
   finally:stage.close()
if __name__=='__main__':unittest.main()
