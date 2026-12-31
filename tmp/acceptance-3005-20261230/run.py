"""Run from release root. Reuse only frozen, local inputs. Supply a fresh evidence directory."""
import datetime as dt, hashlib, json, os, shutil, subprocess as sp, sys, zipfile
from pathlib import Path as P

src = P(__file__).resolve().parent
host = P('tmp/acceptance-3004-20261230/CityHost.java')
out = P(sys.argv[1]).resolve()
out.mkdir()
new = P('client/temp/qa-01a2c3b9/2927')
old = P('client/temp/qa-01a2c33b/2927')
srv = P('client/temp/qa-01a2c31d/2927')
current = new/'candidate/client/build/web-mobile'
baseline = '95726d927511e2cf63b96a3670c43d593c994d84'
def now(): return dt.datetime.now().astimezone().isoformat(timespec='seconds')
def sha(p): return hashlib.sha256(P(p).read_bytes()).hexdigest()
def load(p): return json.loads(P(p).read_bytes())
def put(name, d): (out/name).write_bytes((json.dumps(d,ensure_ascii=False,indent=2)+'\n').encode())
def git(*args): return sp.check_output(['git',*args]).strip().decode()
def receipt(i): return next(P('tmp').glob(f'acceptance-{i}-*/acceptance.json'))
receipts = {i:receipt(i) for i in (2888,2962,2999,3000,3002,3004)}
a,b,d,e,f,city = (load(p) for p in receipts.values())
assert a['scope'] and b['status']=='PASS_STATIC_WITH_NEGATIVE_CONTROLS'
for p in receipts.values():
    assert p.read_bytes()==sp.check_output(['git','show',baseline+':'+p.as_posix()])
assert sha(receipts[3004])=='9cf7581914db770cacb1e65f417dd072caa0b051c69fbc508c5432b286ff6ed2'
assert sha(host)=='4586339f7c92094b2c788eb4b458b534c0e43903f669604199f5c7bd0b04a430'
assert sha(receipts[2999])==e['reuse']['priorReceipt']
assert sha(receipts[3000])==next(h for p,h in f['reuse'].items() if '3000' in p)
z=srv/'B16-2999-local-verified.zip'
assert sha(z)==e['reuse']['priorArchive']
with zipfile.ZipFile(z) as arc:
    assert len(arc.namelist())==490 and arc.testzip() is None
assert git('rev-parse',baseline)==baseline
cp=[P(x) for x in P('client/temp/qa-01a2c377/2927/local02/args').read_text().splitlines()[1].strip('"').split(';')]
dirs=[p for p in cp if p.is_dir()]
assert len(dirs)==5 and all(p.name=='classes' and p.is_relative_to((srv/'build/server').resolve()) for p in dirs)
assert len(cp)==101 and all(p.resolve().is_relative_to(srv.resolve()) and p.exists() for p in cp)
def verify():
    result={'base':baseline,'receipts':{p.as_posix():sha(p) for p in receipts.values()},
        'archive2999':sha(z),'files':{},'settings':{},'tools':{}}
    def check(m,base,count,h,exact=False):
        files=load(m)
        assert len(files)==count and sha(m)==h and all(sha(base/p)==v for p,v in files.items()),m
        if exact: assert set(files)=={p.relative_to(base).as_posix() for p in base.rglob('*') if p.is_file()}
        result['files'][str(m.as_posix())+' @ '+base.as_posix()]=[count,h]
    after=load(new/'build.json')
    assert after['main']=='ed9d711bfbe7da549204cccdef11e95b7fa87c2dd6b34d270312d5469db62b91'
    assert after['manifest']=='0e912bb1b6fbe3d5b0ecd1f592e8f385f9e73d06b19791b5ec1617e953ecd2c9'
    assert after['finalTree']=='817a936d0ee2d30253c8894e5bf5b65bd5f15dee430c4fcb5d9542dd7be55bae'
    assert sha(old/'inputs4.json')==e['inputs']['manifest']
    assert sha(old/'tree4.json')==e['inputs']['finalTree']
    for name,baselineName,changed in [('inputs','inputs4','client/assets/scripts/game/session/AppRoot.ts'),
                                      ('tree','tree4','assets/main/index.js')]:
        orig,actual=load(old/(baselineName+'.json')),load(new/(name+'.json'))
        assert orig.keys()==actual.keys() and [k for k in orig if orig[k]!=actual[k]]==[changed]
    check(new/'inputs.json',new/'candidate',637,after['manifest'])
    check(new/'tree.json',current,340,after['finalTree'],True)
    check(new/'inputs.json',P('.'),637,after['manifest'])
    main=after['main']
    assert sha(current/'assets/main/index.js')==main
    modules={}
    for module in ('game/session/GameApi.ts','game/session/AppRoot.ts','scene/GameBootstrap.ts',
                   'game/track/TrackEvents.ts','game/track/TrackClient.ts','game/track/TrackQueue.ts',
                   'game/social/RallyPanel.ts','scene/SocialPanelView.ts'):
        p='client/assets/scripts/'+module
        assert P(p).read_bytes().replace(b'\r\n',b'\n')==sp.check_output(['git','show',baseline+':'+p]).replace(b'\r\n',b'\n')
        modules[module]=sha(p)
    result['build']={'root':current.as_posix(),'main':main,'parent':baseline,'modules':modules}
    for base in [P('.'),srv/'build']:
        check(srv/'inputs.json',base,1162,f['inputs']['client/temp/qa-01a2c31d/2927/inputs.json @ .'][1])
    tree={p.relative_to(srv.resolve()).as_posix():sha(p) for folder in dirs for p in folder.rglob('*') if p.is_file()}
    jars=[sha(p) for p in cp if p.is_file()]
    r={'classesAndResources':len(tree),'jars':len(jars),'sha256':hashlib.sha256(json.dumps([tree,jars],sort_keys=True).encode()).hexdigest()}
    assert r==f['inputs']['runtime']
    result['runtime']=r
    result['settings']={v['id']:v['value'] for v in load('contract/config/global.json')['rows'] if v['id'] in d['scope']['settings']}
    assert result['settings']==d['scope']['settings']
    result['policy']={v['id']:int(v['value']) for v in load('contract/config/global.json')['rows']
                      if v['id'] in ('TRACK_BATCH_MAX_SIZE','TRACK_BATCH_FLUSH_SECONDS')}
    for p in [P('tools/lib')/name for name in ('cocos-click.mjs','guide-overlay.mjs','preview-server.mjs')]+[src/name for name in ('run.py','rally.mjs')]+[host]:
        result['tools'][p.name]=sha(p)
    return result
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
    def call(*argv):
        return sp.run(argv,env=env,stdout=log,stderr=sp.STDOUT).returncode
    syntax=call(node,'--check',src/'rally.mjs')
    compile_exit=call(java/'javac.exe','-proc:none','-encoding','UTF-8','@'+str(out/'cp'),'-d',classes,host)
    rc=call(node,src/'rally.mjs',out,java/'java.exe') if syntax==compile_exit==0 else 1
after=verify()
put('end.json',dict(start=start,end=now(),syntax=syntax,javac=compile_exit,exit=rc,log=sha(out/'run.log'),beforeEqualsAfter=checks==after))
print((out/'run.log').read_text(encoding='utf8',errors='replace')[-1250:])
assert checks==after
sys.exit(rc)
