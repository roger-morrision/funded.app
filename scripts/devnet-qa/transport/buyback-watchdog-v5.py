"""Prepared-only v5 exact two-role finite watchdog. No wallets or financial transport. Metadata handshake remains in the owning SSH channel."""
import argparse, datetime, hashlib, json, os, pathlib, re, shutil, subprocess, sys, time
MINT='Cpo1Zn6t6nWJY6ruGhVwUqAS3Q4yXybBftv2VgBvnzv6'
CAPS={'buyLamports':'120000000','authorityLamports':'5000000','keeperLamports':'5000','authorityFloorLamports':'3000000000','holdSeconds':285}
COMMANDS={'buyback-worker':['node','scripts/run-v3-buyback-worker.mjs'],'fee-collector':['node','scripts/run-fee-collector.mjs']}
REQUIRED_PINS=('scripts/devnet-e2e/buyback-worker-child.mjs', 'scripts/devnet-e2e/buyback-worker-probe.mjs', 'scripts/devnet-e2e/qa-buyback-original-v4.mjs', 'scripts/devnet-e2e/qa-source-inert-v5.mjs', 'scripts/devnet-e2e/qa-source-metadata-session-v5.mjs', 'scripts/devnet-e2e/qa-source-owner-v4.mjs', 'scripts/devnet-e2e/qa-source-probe-session-v5.mjs', 'scripts/devnet-qa-source-fence.mjs', 'server/agency-execution-journal.mjs', 'server/automatic-reward-chain.mjs', 'server/automatic-reward-file-repository.mjs', 'server/automatic-reward-store.mjs', 'server/collection-transaction.mjs', 'server/devnet-qa-automation-quiescence-v4.mjs', 'server/devnet-qa-direct-actor-gate-v4.mjs', 'server/devnet-qa-reward-file-guard-v4.mjs', 'server/devnet-qa-reward-file-native-policy-v4.mjs', 'server/devnet-qa-reward-file-quiescence.mjs', 'server/devnet-qa-root-control.mjs', 'server/devnet-qa-settlement-original-v4.mjs', 'server/devnet-qa-source-actor-state-v4.mjs', 'server/devnet-qa-source-actors-v4.mjs', 'server/devnet-qa-source-admission.mjs', 'server/devnet-qa-source-composite-v4.mjs', 'server/devnet-qa-source-contract-v4.mjs', 'server/devnet-qa-source-fence.mjs', 'server/devnet-qa-source-history-v4.mjs', 'server/devnet-qa-source-http-gate.mjs', 'server/devnet-qa-source-physical-v4.mjs', 'server/devnet-qa-source-postgres.mjs', 'server/devnet-qa-source-request-v4.mjs', 'server/devnet-qa-source-v3-boundary.mjs', 'server/devnet-qa-x-quiescence.mjs', 'server/fee-router-service.mjs', 'server/reward-bitmap-journal.mjs', 'server/reward-expiry-journal.mjs', 'server/reward-finalized-send.mjs', 'server/reward-payout-journal.mjs', 'server/reward-rent.mjs', 'server/routes/admin.mjs', 'server/routes/keeper-collection.mjs', 'server/routes/v3-buyback.mjs', 'server/routes/v3-creator-settlement.mjs', 'server/routes/v3-routes.mjs', 'server/v3-claim-automation.mjs', 'server/x-wallet-chain-actions.mjs', 'server/x-wallet-reward-transport.mjs')
HELPERS=('buyback-watchdog-v5.py','watchdog-session-v5.py','watchdog-session-v5.mjs','qa-source-controller-v5.mjs')
def encoded(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False)
def digest(v):return hashlib.sha256(encoded(v).encode()).hexdigest()
def iso(epoch):return datetime.datetime.fromtimestamp(epoch,datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
def epoch(value):return datetime.datetime.fromisoformat(value.replace('Z','+00:00')).timestamp()
def code_go(review):return hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest()+':'+digest({k:v for k,v in review.items()if k!='codeGo'})+':watchdog-v5'
def public_key(value):
 if not isinstance(value,str)or not re.fullmatch('[1-9A-HJ-NP-Za-km-z]{32,44}',value):return False
 n=0
 for c in value:n=n*58+'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.index(c)
 return (n.bit_length()+7)//8+len(value)-len(value.lstrip('1'))==32

def validate(r):
 assert set(r)=={'descriptor','fenceManifestHash','sourcePins','rootGo','codeGo','helperHashes'}and r['codeGo']==code_go(r)
 assert set(r['helperHashes'])==set(HELPERS)and all(re.fullmatch('[a-f0-9]{64}',v)for v in r['helperHashes'].values())and r['helperHashes']['buyback-watchdog-v5.py']==code_go(r).split(':')[0]
 d=r['descriptor'];assert set(d)=={'version','cluster','caseId','mint','build','image','appId','leaseId','leaseDigest','issuedAt','deadlineAt','caps','roles','deployment'}
 assert d['version']==1 and d['cluster']=='devnet'and d['mint']==MINT and d['caps']==CAPS
 dep=d['deployment'];assert set(dep)=={'cluster','genesisHash','programId','programDataSha256','authority','keeper','rewardFilePathSha256'}and dep['cluster']=='devnet'and dep['genesisHash']=='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
 for key in ['programDataSha256','rewardFilePathSha256']:assert re.fullmatch('[a-f0-9]{64}',dep[key])
 for key in ['programId','authority','keeper']:assert public_key(dep[key])
 assert dep['authority']!=dep['keeper']
 for key,n in [('caseId',16),('build',40),('appId',64),('leaseId',32),('leaseDigest',64)]:assert re.fullmatch('[a-f0-9]{'+str(n)+'}',d[key])
 assert re.fullmatch('sha256:[a-f0-9]{64}',d['image'])and iso(epoch(d['issuedAt']))==d['issuedAt']and iso(epoch(d['deadlineAt']))==d['deadlineAt']and epoch(d['deadlineAt'])-epoch(d['issuedAt'])==285
 assert isinstance(d['roles'],list)and len(d['roles'])==2 and [x['service']for x in d['roles']]==list(COMMANDS)
 for role in d['roles']:assert set(role)=={'service','id','image','command'}and re.fullmatch('[a-f0-9]{64}',role['id'])and role['image']==d['image']and role['command']==COMMANDS[role['service']]
 assert len({d['appId'],*[x['id']for x in d['roles']]})==3
 assert r['rootGo']==d['build']+':120000000:5000000:5000:3000000000:285'and re.fullmatch('[a-f0-9]{64}',r['fenceManifestHash'])
 assert set(REQUIRED_PINS)==set(r['sourcePins'])and len(r['sourcePins'])<=64
 for path,h in r['sourcePins'].items():assert re.fullmatch(r'(server|scripts|config)/[A-Za-z0-9_./-]+\.(mjs|js|json)',path)and'..'not in pathlib.PurePosixPath(path).parts and re.fullmatch('[a-f0-9]{64}',h)
 return d
def lease_for(r):
 d=validate(r);return{**json.loads(encoded(d)),'version':5,'fenceManifestHash':r['fenceManifestHash'],'timers':[{'service':x['service'],'id':x['id'],'unit':'funded-devnet-buyback-v5-'+d['caseId']+'-'+x['service']}for x in d['roles']]}
def same_lease(r,lease):assert lease==lease_for(r),'Release/verify cannot select another run or extend its original lifetime.'
def reserve(h,d):assert epoch(d['issuedAt'])<=h.now()<epoch(d['deadlineAt'])-30,'Original finite lease signing reserve elapsed.'
def inspect_only(h,r):
 d=validate(r);h.audit(r)
 for role in d['roles']:h.role(role,False)
 return{'readOnly':True,'bothWorkersUnpaused':True,'appPaused':False,'build':d['build'],'appId':d['appId'],'checkedAt':iso(h.now())}
def verify_reserved(h,r,lease):
 d=validate(r);same_lease(r,lease);reserve(h,d);h.audit(r);assert h.owned(lease)
 for role,timer in zip(d['roles'],lease['timers']):h.role(role,True);assert h.timer_active(timer['unit'])
 reserve(h,d);return{'checked':True,'bothWorkersPaused':True,'appPaused':False,'watchdogsActive':True,'deadlineAt':d['deadlineAt'],'caseId':d['caseId'],'leaseId':d['leaseId'],'sourceStatusVerified':False}

def verify(h,r,lease):
 # Docker/timer ownership only. Actual ACTIVE PG/control proof is separately
 # required through the retained metadata PID and every server sign/send gate.
 return verify_reserved(h,r,lease)

def release(h,r,lease):
 d=validate(r);same_lease(r,lease);results=[]
 if not h.owned(lease):
  assert not h.owner_exists()and h.retained(lease),'This host lease does not own these roles; another run must remain untouched.'
  for role in d['roles']:h.role(role,False,release=True)
  return{'released':True,'idempotent':True,'readOnly':True,'caseId':d['caseId'],'leaseId':d['leaseId']}
 try:h.audit(r);audit=True
 except Exception:audit=False
 for role,timer in zip(d['roles'],lease['timers']):
  try:
   try:h.role(role,False,release=True)
   except Exception:h.role(role,True,release=True);h.unpause(role);h.role(role,False,release=True)
   h.timer_cancel(timer['unit']);results.append({'service':role['service'],'id':role['id'],'released':True})
  except Exception:results.append({'service':role['service'],'id':role['id'],'released':False,'watchdogRetained':True})
 # Worker restoration is mandatory even if PG/control is unavailable. Do not
 # invent source closure or financial clearance from these Docker observations.
 restored=all(x['released']for x in results)
 if restored:h.clear_owner(lease)
 return{'released':restored,'roles':results,'sourceClosureVerified':False,'sourceAuditVerified':audit,'caseId':d['caseId'],'leaseId':d['leaseId']}
def arm(h,r):
 d=validate(r);started=h.monotonic();reserve(h,d);h.audit(r);lease=lease_for(r)
 def arm_budget():assert 0<=h.monotonic()-started<9,'Original arm budget elapsed before a new reservation or pause.'
 if h.retained(lease):assert h.owned(lease);verify_reserved(h,r,lease);return lease
 for role in d['roles']:h.role(role,False)
 # Claim is outside rollback: losing a claim must never release another run.
 h.claim(lease)
 try:
  h.persist(lease)
  # All independent timers exist before either caller can be paused.
  for timer in lease['timers']:h.timer_arm(timer['unit'],timer['id'],epoch(d['deadlineAt']));assert h.timer_active(timer['unit'])
  # The owning persistent stage, not a new app CLI, supplies exactly one
  # validated response from its preattested metadata PID. This is channel
  # coordination, never a PG proof brand or an alternate signing permission.
  reserve(h,d);arm_budget();h.reservation_receipt(r,lease)
  assert h.monotonic()-started<9,'Original arm budget elapsed during PG reservation.'
  for role in d['roles']:
   h.role(role,False);reserve(h,d);arm_budget();h.pause(role);h.role(role,True)
  reserve(h,d)
  verify(h,r,lease);assert h.monotonic()-started<9 and epoch(d['deadlineAt'])-h.now()>270,'Setup consumed the original quote/hold budget.'
  return lease
 except BaseException:
  release(h,r,lease);raise
class PhysicalHost:
 """Fixed Docker/systemd/app CLI commands only; no role or shell selectors."""
 def __init__(self,review):self.review=review;self.d=validate(review);self.docker=shutil.which('docker');assert os.geteuid()==0 and self.docker and self.docker.startswith('/');self.started=time.monotonic()
 def now(self):return time.time()
 def monotonic(self):return time.monotonic()
 def command(self,args,timeout=5):return subprocess.check_output(args,text=True,stderr=subprocess.DEVNULL,timeout=timeout).strip()
 def inspect(self,identity):return json.loads(self.command([self.docker,'inspect',identity]))[0]
 def checked(self,role,identity,image,command=None,release=False):
  x=self.inspect(identity);labels=x['Config']['Labels'];env=x['Config']['Env'];assert x['Id']==identity and x['Image']==image and x['State']['Running']
  assert labels['com.docker.compose.project']=='funded-vip-devnet'and labels['com.docker.compose.service']==role and labels['org.opencontainers.image.revision']==self.d['build']
  assert 'SOLANA_CLUSTER=devnet'in env and 'FUNDED_BUILD_ID='+self.d['build']in env
  if command is not None:assert x['Config']['Cmd']==command
  if not release:assert x['Name']=='/funded-vip-devnet-'+role+'-1'and self.command([self.docker,'inspect','-f','{{.Id}}','funded-vip-devnet-'+role+'-1'])==identity
  return x
 def audit(self,r):
  assert not self.checked('app',self.d['appId'],self.d['image'])['State']['Paused']
  for role in self.d['roles']:self.checked(role['service'],role['id'],role['image'],role['command'])
  code="import fs from'node:fs/promises';import{createHash}from'node:crypto';const pins="+json.dumps(r['sourcePins'])+";let total=0;for(const[p,h]of Object.entries(pins)){const s=await fs.stat('/app/'+p);if(!s.isFile()||s.size>40960||(total+=s.size)>2097152)throw Error('Source bounds');const b=await fs.readFile('/app/'+p);if(b.length!==s.size||createHash('sha256').update(b).digest('hex')!==h)throw Error('Source changed');}console.log('PINNED');"
  assert self.command([self.docker,'exec','--user','node','-w','/app',self.d['appId'],'node','--input-type=module','-e',code],8)=='PINNED'
 def persist(self,lease):
  path=pathlib.Path('/tmp/funded-devnet-buyback-v5.'+self.d['caseId']+'.'+self.d['leaseId']);path.mkdir(mode=0o700,exist_ok=True);assert path.is_dir()and not path.is_symlink()and path.stat().st_uid==0 and path.stat().st_mode&0o077==0;file=path/'lease.json'
  if file.exists():assert json.loads(file.read_text())==lease;return
  with open(file,'x')as f:f.write(encoded(lease)+'\n');f.flush();os.fsync(f.fileno())
  os.chmod(file,0o600);fd=os.open(path,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
 def retained(self,lease):
  path=pathlib.Path('/tmp/funded-devnet-buyback-v5.'+self.d['caseId']+'.'+self.d['leaseId'])/'lease.json'
  if not path.exists():return False
  assert not path.is_symlink()and json.loads(path.read_text())==lease
  return True
 def owner_record(self):
  path=pathlib.Path('/tmp/funded-devnet-buyback-v5-owner.json')
  if not path.exists():return None
  s=path.lstat();assert not path.is_symlink()and s.st_uid==0 and s.st_mode&0o077==0 and s.st_size<=32000
  return json.loads(path.read_text())
 def owned(self,lease):return self.owner_record()==lease
 def owner_exists(self):return self.owner_record()is not None
 def claim(self,lease):
  assert self.owner_record()is None,'Existing host ownership requires exact original release.'
  fd=os.open('/tmp/funded-devnet-buyback-v5-owner.json',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'w')as f:f.write(encoded(lease)+'\n');f.flush();os.fsync(f.fileno())
  directory=os.open('/tmp',os.O_DIRECTORY);os.fsync(directory);os.close(directory)
 def clear_owner(self,lease):
  assert self.owned(lease);os.unlink('/tmp/funded-devnet-buyback-v5-owner.json');directory=os.open('/tmp',os.O_DIRECTORY);os.fsync(directory);os.close(directory)
 def timer_arm(self,unit,identity,deadline):
  self.command(['systemd-run','--quiet','--unit='+unit,'--on-calendar=@'+format(deadline,'.6f'),'--timer-property=AccuracySec=1us','--timer-property=RandomizedDelaySec=0','--property=Type=oneshot','--',self.docker,'unpause',identity])
 def timer_active(self,unit):return self.command(['systemctl','is-active',unit+'.timer'])=='active'
 def role(self,role,paused,release=False):assert self.checked(role['service'],role['id'],role['image'],role['command'],release)['State']['Paused']==paused
 def pause(self,role):self.command([self.docker,'pause',role['id']])
 def unpause(self,role):self.command([self.docker,'unpause',role['id']])
 def timer_cancel(self,unit):
  try:self.command(['systemctl','stop',unit+'.timer'])
  except subprocess.CalledProcessError:assert self.command(['systemctl','show','-p','LoadState','--value',unit+'.timer'])=='not-found'
 def reservation_receipt(self,r,lease):
  challenge=os.urandom(32).hex();event={'event':'timers-ready-for-reservation','challenge':challenge,'lease':lease,'leaseHash':digest(lease),'manifestHash':r['fenceManifestHash']}
  print(encoded(event),flush=True)
  line=sys.stdin.buffer.readline(128001);assert len(line)<=128000 and line.endswith(b'\n')
  frame=json.loads(line);assert set(frame)=={'type','challenge','leaseHash','manifestHash','metadataResponse'}and frame['type']=='metadata-reserved'and frame['challenge']==challenge and frame['leaseHash']==digest(lease)and frame['manifestHash']==r['fenceManifestHash']
  response=frame['metadataResponse'];assert response['version']==1 and response['role']=='qa-source-metadata'and response['type']=='metadata-result'and response['action']=='reserve'and response['ok']is True and type(response['id'])is int
  value=response['value'];assert set(value)=={'status','reservation'}and value['status']=='reserving'
  v=value['reservation'];d=r['descriptor'];assert set(v)=={'version','reservationId','caseId','mint','manifestHash','revision','financialStateHash','issuedAt','deadlineAt','deployment'}and v['version']==4 and re.fullmatch('[a-f0-9]{32}',v['reservationId'])and re.fullmatch('[a-f0-9]{64}',v['financialStateHash'])and type(v['revision'])is int and v['revision']>0
  assert all(v[k]==d[k]for k in ['caseId','mint','issuedAt','deadlineAt','deployment'])and v['manifestHash']==r['fenceManifestHash']
  return {'coordinationOnly':True,'reservationId':v['reservationId']}

def main(argv):
 p=argparse.ArgumentParser();p.add_argument('--execute',action='store_true');p.add_argument('--code-go');p.add_argument('--action',choices=['inspect','arm','verify','release'],required=True);v=p.parse_args(argv);payload=json.load(sys.stdin);r=payload['review'];validate(r)
 if not v.execute:print(encoded({'mode':'prepared-only','caseId':r['descriptor']['caseId'],'actions':0,'financialSignatures':0}));return
 assert v.code_go==r['codeGo'];h=PhysicalHost(r);result=(inspect_only if v.action=='inspect'else arm)(h,r)if v.action in{'inspect','arm'}else (verify if v.action=='verify'else release)(h,r,payload['lease']);print(encoded(result))
if __name__=='__main__':
 try:main(sys.argv[1:])
 except BaseException:print('Exact finite watchdog refused; retain originals and independent timers.',file=sys.stderr);sys.exit(1)
