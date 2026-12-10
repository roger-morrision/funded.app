"""Source-only owning SSH stage. Two persistent inert Node channels; no financial commands.
All protocol observations are coordination, never native/PG proof brands.
No reconnect, replay, socket/listener, helper Node SDK CLI or automatic case retry.
"""
import hashlib,importlib.util,json,pathlib,re,runpy,shlex,sys,threading,time
from concurrent.futures import ThreadPoolExecutor
HERE=pathlib.Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('finite_watchdog_v5',HERE/'buyback-watchdog-v5.py');w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
META='qa-source-metadata';PARENT='qa-buyback-parent';CHILDREN=['qa-buyback-crash','qa-buyback-timeout','qa-buyback-recovery','qa-buyback-duplicate']
ACTIONS={'prestart','bind','activate-metadata','arm','collect','promote','inspect-source','verify-active','verify','release','close-source'}
READS={'verify'}

def target_valid(t):
 assert set(t)=={'version','cluster','build','image','appId','roles','sourcePins','helperHashes','controlCodeGoSha256'}and t['version']==5 and t['cluster']=='devnet'
 for k,n in [('build',40),('appId',64),('controlCodeGoSha256',64)]:assert re.fullmatch('[a-f0-9]{'+str(n)+'}',t[k])
 assert re.fullmatch('sha256:[a-f0-9]{64}',t['image'])and type(t['roles'])is list and len(t['roles'])==2
 for row,(name,argv)in zip(t['roles'],w.COMMANDS.items()):assert set(row)=={'service','id','image','command'}and row['service']==name and row['image']==t['image']and row['command']==argv and re.fullmatch('[a-f0-9]{64}',row['id'])
 assert len({t['appId'],*[v['id']for v in t['roles']]})==3
 assert set(w.REQUIRED_PINS)==set(t['sourcePins'])and len(t['sourcePins'])<=64
 for path,h in t['sourcePins'].items():assert re.fullmatch(r'(server|scripts|config)/[A-Za-z0-9_./-]+\.(mjs|js|json)',path)and'..'not in pathlib.PurePosixPath(path).parts and re.fullmatch('[a-f0-9]{64}',h)
 assert set(t['helperHashes'])==set(w.HELPERS)
 for name,h in t['helperHashes'].items():assert hashlib.sha256((HERE/name).read_bytes()).hexdigest()==h,'Pinned helper changed before SSH.'
 return w.encoded(t)

def target_go(t):return w.digest(t)+':'+t['helperHashes']['buyback-watchdog-v5.py']+':source-stage-v5'

def validate(frame):
 assert type(frame)is dict and set(frame)=={'id','target','codeGo','action','parameters'}and type(frame['id'])is int and 1<=frame['id']<=128
 t=frame['target'];context=target_valid(t);assert frame['codeGo']==target_go(t)
 a=frame['action'];p=frame['parameters'];assert a in ACTIONS and type(p)is dict
 assert set(p)==({'review','binding'}if a=='bind'else set())
 if a=='bind':
  r=p['review'];w.validate(r);assert all(r['descriptor'][k]==t[k]for k in ['build','image','appId','roles'])and r['sourcePins']==t['sourcePins']and r['helperHashes']==t['helperHashes'];b=p['binding'];assert set(b)=={'caseId','manifestHash','identityHash','bootId'}and b['caseId']==r['descriptor']['caseId']and b['manifestHash']==r['fenceManifestHash']and all(re.fullmatch('[a-f0-9]{64}',b[k])for k in ['manifestHash','identityHash','bootId'])
 return context

def audit_code(t):
 # Every action rechecks exact current Docker identity/config and source bytes.
 # The extra exec here is BUILTINS ONLY read inspection, never an app writer.
 return """import json,subprocess,hashlib
T=TARGET
for role,identity,command in [('app',T['appId'],None)]+[(r['service'],r['id'],r['command'])for r in T['roles']]:
 x=json.loads(subprocess.check_output(['docker','inspect',identity],timeout=5))[0];l=x['Config']['Labels'];env=x['Config']['Env'];assert x['Id']==identity and x['Image']==T['image']and x['State']['Running']and l['com.docker.compose.project']=='funded-vip-devnet'and l['com.docker.compose.service']==role and l['org.opencontainers.image.revision']==T['build']and 'SOLANA_CLUSTER=devnet'in env and 'FUNDED_BUILD_ID='+T['build']in env
 assert subprocess.check_output(['docker','inspect','-f','{{.Id}}','funded-vip-devnet-'+role+'-1'],text=True,timeout=5).strip()==identity
 if command is not None:assert x['Config']['Cmd']==command
 else:assert not x['State']['Paused']and 'FUNDED_DEVNET_QA_SOURCE_CONTROL_DIR=/run/funded-devnet-qa'in env and 'FUNDED_DEVNET_QA_SOURCE_CONTROL_CODE_GO_SHA256='+T['controlCodeGoSha256']in env and 'FUNDED_DEVNET_QA_SOURCE_FENCE_ENABLED=true'in env
code="import fs from'node:fs/promises';import{createHash}from'node:crypto';const p="+json.dumps(T['sourcePins'])+";let total=0;for(const[path,h]of Object.entries(p)){const s=await fs.stat('/app/'+path);if(!s.isFile()||s.size>40960||(total+=s.size)>2097152)throw Error('Source bounds');const b=await fs.readFile('/app/'+path);if(b.length!==s.size||createHash('sha256').update(b).digest('hex')!==h)throw Error('Changed source');}console.log('PINNED');"
assert subprocess.check_output(['docker','exec','--user','node','-w','/app',T['appId'],'/usr/local/bin/node','--input-type=module','-e',code],text=True,stderr=subprocess.DEVNULL,timeout=8).strip()=='PINNED'
print('CHECKED',flush=True)
""".replace('TARGET',repr(t),1)

def remote_audit(client,t):
 incoming,outgoing,errors=client.exec_command('python3 -u -c '+shlex.quote(audit_code(t)),timeout=35)
 try:incoming.channel.shutdown_write();assert outgoing.read(65).strip()in{b'CHECKED','CHECKED'}and outgoing.channel.recv_exit_status()==0 and len(errors.read(1001))<=1000
 finally:incoming.channel.close()

class NodeSlot:
 def __init__(self,client,target,role):
  assert role in{META,PARENT};self.role=role;self.sequence=0;self.bound=None;self.ready=None;self.active=False;self.closed=False;self.total=0
  command=['docker','exec','--user','node','-i','-w','/app',target['appId'],'/usr/local/bin/node','/app/scripts/devnet-e2e/qa-source-inert-v5.mjs','--role',role]
  self.incoming,self.outgoing,self.errors=client.exec_command(shlex.join(command),timeout=65);v=self.row();assert v.get('type')=='ready'and v.get('role')==role and v.get('version')==1 and type(v.get('pid'))is int and v['pid']>0 and v.get('applicationImports')==0
  if role==PARENT:assert [c.get('role')for c in v['children']]==CHILDREN and len({v['pid'],*[c['pid']for c in v['children']]})==5 and all(c.get('applicationImports')==0 for c in v['children'])
  self.ready=v
 def row(self):
  assert not self.closed;line=self.outgoing.readline(80000001);size=len(line.encode()if isinstance(line,str)else line);self.total+=size;assert size<=80000000 and self.total<=160000000 and line.endswith('\n'if isinstance(line,str)else b'\n');v=json.loads(line);assert type(v)is dict;return v
 def send(self,frame):
  wire=w.encoded(frame)+'\n';assert len(wire.encode())<=128000 and not self.closed;self.incoming.write(wire);self.incoming.flush()
 def bind(self,b):
  assert self.bound is None;self.send({'version':1,'type':'bind','id':1,**{k:b[k]for k in ['caseId','manifestHash','identityHash']}});v=self.row();assert set(v)=={'version','role','type','caseId','manifestHash','identityHash','applicationImports'}and v['version']==1 and v['role']==self.role and v['type']=='bound'and v['applicationImports']==0 and all(v[k]==b[k]for k in ['caseId','manifestHash','identityHash']);self.bound=dict(b);return v
 def activate_metadata(self):
  assert self.role==META and self.bound and not self.active;self.send({'version':1,'type':'activate','id':2,'mode':'metadata'});v=self.row();assert v.get('type')=='activated'and v.get('role')==META and v.get('applicationImports')==1;v=self.row();assert v.get('type')=='metadata-ready'and v.get('role')==META and all(v[k]==self.bound[k]for k in ['caseId','manifestHash','identityHash','bootId'])and v.get('financialSignatures')==0 and v.get('transactionsSubmitted')==0;self.active=True;return v
 def request(self,action):
  assert self.role==META and self.active and self.bound;self.sequence+=1;assert self.sequence<=12;self.send({'version':1,'type':'metadata','id':self.sequence,'action':action});v=self.row();assert set(v)=={'version','role','type','id','action','caseId','manifestHash','identityHash','bootId','ok','value'}and v['version']==1 and v['role']==META and v['type']=='metadata-result'and v['id']==self.sequence and v['action']==action and v['ok']is True and all(v[k]==self.bound[k]for k in ['caseId','manifestHash','identityHash','bootId']);return v
 def close(self):
  if self.closed:return
  self.closed=True;self.incoming.channel.close()

def perform_host(client,review,action,metadata=None):
 body=(HERE/'buyback-watchdog-v5.py').read_text().split("if __name__=='__main__':")[0];own=hashlib.sha256((HERE/'buyback-watchdog-v5.py').read_bytes()).hexdigest();body=body.replace("hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest()",repr(own))
 body+='\nR='+repr(review)+'\nH=PhysicalHost(R)\nV='+action+'(H,R'+(',lease_for(R)'if action in{'verify','release'}else'')+')\nprint(encoded({"hostResult":V}),flush=True)\n'
 incoming,outgoing,errors=client.exec_command('python3 -u -c '+shlex.quote(body),timeout=12 if action=='arm'else 65);final=None;acknowledged=False
 try:
  while True:
   line=outgoing.readline(128001)
   if not line:break
   assert len(line.encode()if isinstance(line,str)else line)<=128000 and line.endswith('\n'if isinstance(line,str)else b'\n');v=json.loads(line);assert type(v)is dict and final is None
   if v.get('event')=='timers-ready-for-reservation':
    assert action=='arm'and not acknowledged and metadata is not None and set(v)=={'event','challenge','lease','leaseHash','manifestHash'}and v['lease']==w.lease_for(review)and v['leaseHash']==w.digest(v['lease'])and v['manifestHash']==review['fenceManifestHash']and re.fullmatch('[a-f0-9]{64}',v['challenge'])
    # This is the only producer of the private host ACK: the actual retained
    # metadata channel's current correlated response, never caller parameters.
    reply=metadata.request('reserve');reservation=reply['value']['reservation'];assert reply['value']['status']=='reserving'and all(reservation[k]==review['descriptor'][k]for k in ['caseId','mint','issuedAt','deadlineAt','deployment'])and reservation['manifestHash']==review['fenceManifestHash'];incoming.write(w.encoded({'type':'metadata-reserved','challenge':v['challenge'],'leaseHash':v['leaseHash'],'manifestHash':v['manifestHash'],'metadataResponse':reply})+'\n');incoming.flush();acknowledged=True
   else:assert set(v)=={'hostResult'};final=v['hostResult']
  assert final is not None and outgoing.channel.recv_exit_status()==0 and len(errors.read(32001))<=32000
  if action=='arm':assert acknowledged
  return final
 finally:incoming.channel.close()

class StageSession:
 def __init__(self,connect,emit):
  self.connect=connect;self.emit=emit;self.client=None;self.client_closed=False;self.failed=False;self.lock=threading.RLock();self.connection_lock=threading.Lock();self.output_lock=threading.Lock();self.pool=ThreadPoolExecutor(max_workers=2);self.started=time.monotonic();self.target=None;self.context=None;self.review=None;self.binding=None;self.slots={};self.seen=set();self.pending=0;self.busy=False;self.arm_attempted=False;self.armed=False;self.total=0
 def client_once(self):
  with self.connection_lock:
   assert not self.failed
   if self.client is None:self.client=self.connect()
   assert not self.failed;return self.client
 def poison(self):
  with self.lock:self.failed=True
  with self.connection_lock:
   for slot in self.slots.values():slot.close()
   if self.client is not None and not self.client_closed:self.client_closed=True;self.client.close()
 def submit(self,frame):
  try:
   frame=json.loads(w.encoded(frame));context=validate(frame);mutation=frame['action']not in READS
   with self.lock:
    assert not self.failed and time.monotonic()-self.started<=600 and frame['id']not in self.seen and len(self.seen)<128 and self.pending<16 and not self.busy and(not mutation or self.pending==0)
    if self.context is None:self.context=context;self.target=json.loads(context)
    assert context==self.context;self.seen.add(frame['id']);self.pending+=1;self.busy=mutation
   return self.pool.submit(self.work,frame)
  except BaseException:self.poison();raise
 def output(self,value):
  line=w.encoded(value);assert len(line.encode())<=512000
  with self.output_lock:self.total+=len(line.encode())+1;assert self.total<=4000000;self.emit(line)
 def operation(self,client,frame):
  a=frame['action']
  # Exact old-role restoration cannot depend on the current app still existing.
  # PhysicalHost.release checks each original role/image/command itself.
  if a!='release':remote_audit(client,self.target)
  if a=='prestart':
   assert not self.slots and self.review is None
   for role in [META,PARENT]:self.slots[role]=NodeSlot(client,self.target,role)
   return{'metadata':self.slots[META].ready,'parent':self.slots[PARENT].ready,'inventoryVerified':False,'applicationImports':0}
  if a=='bind':
   assert self.review is None and set(self.slots)=={META,PARENT};r=frame['parameters']['review'];b=frame['parameters']['binding'];self.review=json.loads(w.encoded(r));self.binding=dict(b)
   values=[self.slots[role].bind(b)for role in [META,PARENT]];return{'bound':values,'bootId':b['bootId'],'identityHash':b['identityHash'],'pgProof':False}
  assert self.review is not None and self.binding is not None
  if a=='activate-metadata':return self.slots[META].activate_metadata()
  if a=='arm':
   assert not self.arm_attempted and self.slots[META].active;self.arm_attempted=True;value=perform_host(client,self.review,'arm',self.slots[META]);self.armed=True;return value
  if a in{'collect','promote','inspect-source','verify-active','close-source'}:
   assert self.slots[META].active
   if a in{'collect','promote','verify-active'}:assert self.armed
   return self.slots[META].request({'inspect-source':'inspect','close-source':'close'}.get(a,a))
  assert a in{'verify','release'}and self.arm_attempted
  return perform_host(client,self.review,a)
 def work(self,frame):
  accounted=False;timer=threading.Timer(12 if frame['action']=='arm'else 65,self.poison);timer.daemon=True;timer.start()
  try:
   value=self.operation(self.client_once(),frame)
   with self.lock:assert not self.failed;self.pending-=1;self.busy=False;accounted=True
   timer.cancel();self.output({'id':frame['id'],'ok':True,'value':value})
  except BaseException:
   self.poison()
   try:self.output({'id':frame['id'],'ok':False,'error':'REFUSED'})
   except BaseException:pass
  finally:
   timer.cancel()
   if not accounted:
    with self.lock:self.pending-=1;self.busy=False
 def close(self):self.poison();self.pool.shutdown(wait=False,cancel_futures=True)

def local_connector_path():return HERE.parents[2]/'tmp'/'remote-deploy.py'

def load_local_connector():
 # Operator-local ignored bridge only. Nothing private is copied or committed.
 path=local_connector_path()
 if not path.is_file()or path.is_symlink():raise RuntimeError('LOCAL_SSH_CONNECTOR_REQUIRED')
 connector=runpy.run_path(str(path)).get('connect')
 if not callable(connector):raise RuntimeError('LOCAL_SSH_CONNECTOR_INTERFACE_REQUIRED')
 return connector

def main():
 assert sys.argv[1:]==['--captured-watchdog-v5']
 def connect():return load_local_connector()()
 session=StageSession(connect,lambda row:print(row,flush=True))
 try:
  while True:
   line=sys.stdin.buffer.readline(128001)
   if not line:break
   assert len(line)<=128000 and line.endswith(b'\n');session.submit(json.loads(line))
 finally:session.close()
if __name__=='__main__':
 try:main()
 except BaseException:sys.exit(1)
