import subprocess as sp, os,sys,hashlib,json,xml.etree.ElementTree as ET,datetime as dt
from pathlib import Path as P
def sha(p):return hashlib.sha256(P(p).read_bytes()).hexdigest()
def load(p):return json.loads(P(p).read_bytes())
def dump(p,data):P(p).write_bytes((json.dumps(data,ensure_ascii=False,indent=2)+'\n').encode())
def now():return dt.datetime.now().astimezone().isoformat(timespec='seconds')
q=P(__file__).resolve().parent
out=q/sys.argv[1]
out.mkdir()
prev=P('client/temp/qa-01a2c33b/2927')
srv=P('client/temp/qa-01a2c31d/2927')
root=prev/'b4/client/build/web-mobile'
rcpt=P('tmp/acceptance-3000-20261230/acceptance.json')
a=load(rcpt)['inputs']
assert sha(prev/'inputs4.json')==a['manifest'] and sha(prev/'tree4.json')==a['finalTree'] and sha(root/'assets/main/index.js')==a['main']
xml=next((srv/'build/server/game-web/target/surefire-reports').glob('TEST-*.xml'))
cp=[P(v) for v in ET.parse(xml).find(".//property[@name='java.class.path']").get('value').split(';') if v and not v.endswith('test-classes')]
dirs=[d for d in cp if d.is_dir()]
assert len(dirs)==5 and all(d.name=='classes' and d.is_relative_to((srv/'build/server').resolve()) for d in dirs)
assert all(p.exists() for p in cp) and len(cp)==101
(out/'args').write_text('-cp\n"'+(';'.join(p.as_posix() for p in cp))+'"\ncom.ironoath.web.Application\n',encoding='utf8')
def verify():
 checks={}
 for m,where,count in [(prev/'tree4.json',root,340),(prev/'inputs4.json',P('.'),637),(srv/'inputs.json',P('.'),1162),(srv/'inputs.json',srv/'build',1162)]:
  files=load(m)
  assert len(files)==count and all(sha(where/p)==h for p,h in files.items()),str(m)
  if where==root:assert set(files)=={p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}
  checks[str(m.as_posix())+' @ '+where.as_posix()]=[len(files),sha(m)]
 old=P('tmp/acceptance-2912-20261228/acceptance.json')
 for k,v in load(old)['sources'].items():
  if k.endswith(('/NoticeService.java','/OpsAppService.java','/NoticeAndHotUpdateEndpointTest.java')):
   assert sha(k)==v
   checks[k]=v
 for p in (rcpt,old,P('tmp/acceptance-2999-20261230/acceptance.json'),P('contract/config/global.json'),P('contract/config/notice.json'),P('tools/lib/preview-server.mjs'),P('tools/lib/guide-overlay.mjs'),xml,root/'assets/main/index.js'):checks[p.as_posix()]=sha(p)
 checks['HEAD']=sp.check_output(['git','rev-parse','HEAD'],encoding='utf8').strip()
 assert checks['HEAD']=='6293cdbf9464078713fa67002f2734c4c982a509'
 tree={p.relative_to(srv.resolve()).as_posix():sha(p) for d in dirs for p in d.rglob('*') if p.is_file()}
 libs=[sha(p) for p in cp if p.is_file()]
 checks['runtime']={'classesAndResources':len(tree),'jars':len(libs),'sha256':hashlib.sha256(json.dumps([tree,libs],sort_keys=True).encode()).hexdigest()}
 return checks
before=verify()
prior=load('tmp/acceptance-3001-20261230/acceptance.json')['inputs']
assert all(k=='HEAD' or before[k]==v for k,v in prior.items())
for p,v in load('tmp/acceptance-2940-20261229/acceptance.json')['sourceSha256'].items():
 if p.endswith('NetworkNotice.ts'):assert sha(p)==v
dump(out/'inputs.json',before)
env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','PROGRAMDATA','LOCALAPPDATA','USERPROFILE','APPDATA','PROCESSOR_ARCHITECTURE','PROGRAMFILES','PROGRAMFILES(X86)','SYSTEMDRIVE')}
env.update(TEMP=str(out),TMP=str(out),NO_PROXY='127.0.0.1,localhost')
node='D:/Java/nodejs/node20.13.0/node.exe'
probe=q/'login.mjs'
args=[node,str(probe),str(root.resolve()),str(out)]
log=out/'run.log'
stamp=now()
with log.open('xb') as f:r=sp.run(args,env=env,stdout=f,stderr=sp.STDOUT)
after=verify()
dump(out/'end.json',dict(start=stamp,end=now(),exit=r.returncode,log=sha(log),driver=sha(__file__),probe=sha(probe),beforeEqualsAfter=before==after))
print(log.read_text(encoding='utf8',errors='replace')[-1200:])
assert before==after
sys.exit(r.returncode)
