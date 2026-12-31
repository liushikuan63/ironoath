"""Run from the release root with a fresh local output path and optional rebuilt client root."""
import datetime, hashlib, json, os, shutil, subprocess as sp, sys
from pathlib import Path as P

src = P(__file__).resolve().parent
out = P(sys.argv[1]).resolve()
out.mkdir()
old = P('client/temp/mail-web-01a2c417')
srv = P('client/temp/qa-01a2c31d/2927')
web = P(sys.argv[2]) if len(sys.argv)>2 else old
root = web/'candidate/client/build/web-mobile'
host = P('tmp/acceptance-3004-20261230/CityHost.java')
base = 'a43663bc2ae06e57b713331ad33adc3b9c5cd50b'
app = 'client/assets/scripts/scene/GameBootstrap.ts'
def now(): return datetime.datetime.now().astimezone().isoformat(timespec='seconds')
def load(p): return json.loads(P(p).read_bytes())
def sha(p): return hashlib.sha256(P(p).read_bytes()).hexdigest()
def put(name,v): (out/name).write_bytes((json.dumps(v,ensure_ascii=False,indent=2)+'\n').encode())
def check(m,folder,n,digest,exact=False):
    assert sha(m)==digest and len(load(m))==n,m
    for f,h in load(m).items():
        assert sha(folder/f)==h,f
    if exact: assert set(load(m))=={p.relative_to(folder).as_posix() for p in folder.rglob('*') if p.is_file()}
    return [n,digest]
cp=[P(x) for x in P('client/temp/qa-01a2c377/2927/local02/args').read_text().splitlines()[1].strip('"').split(';')]
dirs=[p for p in cp if p.is_dir()]
assert len(dirs)==5 and len(cp)==101 and all(p.resolve().is_relative_to(srv.resolve()) and p.exists() for p in cp)
def verify():
    receipts={i:next(P('tmp').glob(f'acceptance-{i}-*/acceptance.json')) for i in [2946,3002,3004,3007]}
    for p in [*receipts.values(),host]:
        assert p.read_bytes().replace(b'\r\n',b'\n')==sp.check_output(['git','show',base+':'+p.as_posix()])
    assert sha(host)=='4586339f7c92094b2c788eb4b458b534c0e43903f669604199f5c7bd0b04a430'
    login=load(receipts[3002])
    info={'base':base,'reuse':{p.as_posix():sha(p) for p in receipts.values()},'inputs':{}}
    inputs=info['inputs']
    oldsrc='7837d83d6619a6a6425598dfcb93c0e558f80de6250b3485ee2fdb9526a54e42'
    oldtree='e48f63137db9f20cc270ebe074c1747b37493bdbc910f4a8ff5e3e6eb95815ed'
    inputs['3007src']=check(old/'inputs.json',old/'candidate',637,oldsrc)
    inputs['3007web']=check(old/'tree.json',old/'candidate/client/build/web-mobile',340,oldtree,True)
    assert load(receipts[2946])['passed']==5
    assert load(receipts[3007])['source']['client/assets/scripts/game/session/AppRoot.ts']==sha(old/'candidate/client/assets/scripts/game/session/AppRoot.ts')
    build=load(web/'build.json')
    changes=[app,'client/assets/scripts/game/session/AppRoot.ts'] if web.name=='final' else [app]
    for name,only in [('inputs.json',changes),('tree.json',['assets/main/index.js'])]:
        before,after=load(old/name),load(web/name)
        assert before.keys()==after.keys()
        assert sorted(f for f in before if before[f]!=after[f])==([] if web==old else sorted(only))
    for folder in [web/'candidate',P('.')]:
        inputs[str(folder)]=check(web/'inputs.json',folder,637,build['manifest'])
    inputs['web']=check(web/'tree.json',root,340,build['finalTree'],True)
    assert sha(root/'assets/main/index.js')==build['main']
    assert (web/'build.exit').read_text().strip()=='0'
    assert sha(web/'build-wrapper.log')==build['wrapper'] and sha(web/'build.log')==build['log']
    info['build']=dict(root=root.as_posix(),**build)
    for folder in [P('.'),srv/'build']:
        inputs['server '+str(folder)]=check(srv/'inputs.json',folder,1162,login['inputs']['client/temp/qa-01a2c31d/2927/inputs.json @ .'][1])
    tree={p.relative_to(srv.resolve()).as_posix():sha(p) for folder in dirs for p in folder.rglob('*') if p.is_file()}
    jars=[sha(p) for p in cp if p.is_file()]
    runtime={'classesAndResources':len(tree),'jars':len(jars),'sha256':hashlib.sha256(json.dumps([tree,jars],sort_keys=True).encode()).hexdigest()}
    assert runtime==login['inputs']['runtime']
    info['runtime']=runtime
    info['tools']={p.name:sha(p) for p in [host,src/'run.py',src/'stage.mjs',*[P('tools/lib')/(n+'.mjs') for n in ('guide-overlay','cocos-click','preview-server')]]}
    return info
start=now()
checks=verify()
put('inputs.json',checks)
shutil.copytree('contract/config',out/'config')
for p in P('contract/config').glob('*.json'): assert sha(p)==sha(out/'config'/p.name)
java=P('D:/Java/jdk/microsoft-jdk-17/bin')
node='D:/Java/nodejs/node20.13.0/node.exe'
env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','PROGRAMDATA','LOCALAPPDATA','USERPROFILE','APPDATA','PROCESSOR_ARCHITECTURE','PROGRAMFILES','PROGRAMFILES(X86)','SYSTEMDRIVE')}
env.update(TEMP=str(out),TMP=str(out),NO_PROXY='127.0.0.1,localhost')
classes=out/'classes'
classes.mkdir()
(out/'cp').write_text('-cp\n"'+';'.join(p.as_posix() for p in cp+[classes])+'"\n',encoding='utf8')
with (out/'run.log').open('xb') as log:
    def call(*argv): return sp.run(argv,env=env,stdout=log,stderr=sp.STDOUT).returncode
    syntax=call(node,'--check',src/'stage.mjs')
    compile_exit=call(java/'javac.exe','-proc:none','-encoding','UTF-8','@'+str(out/'cp'),'-d',classes,host)
    rc=call(node,src/'stage.mjs',out,java/'java.exe') if syntax==compile_exit==0 else 1
after=verify()
put('end.json',dict(start=start,end=now(),syntax=syntax,javac=compile_exit,exit=rc,log=sha(out/'run.log'),beforeEqualsAfter=checks==after))
print((out/'run.log').read_text(encoding='utf8',errors='replace')[-1250:])
assert checks==after
sys.exit(rc)
