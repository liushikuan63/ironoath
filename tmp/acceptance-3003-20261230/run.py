"""Run from release root. Reuse only frozen, local inputs. Supply a fresh evidence directory."""
import datetime as dt, hashlib, json, os, shutil, subprocess as sp, sys, zipfile
from pathlib import Path as P

src = P(__file__).resolve().parent
out = P(sys.argv[1]).resolve()
out.mkdir()
old = P('client/temp/qa-01a2bf3d/2927/notice-web')
new = P('client/temp/qa-01a2c33b/2927')
srv = P('client/temp/qa-01a2c31d/2927')
legacy = old/'client/build/web-mobile'
current = new/'b4/client/build/web-mobile'
baseline = 'fbe8d4a2389942d52a1a3eadbac898733cd368af'
release = '8d421c6a4c5cdae83609b6e9576c124c89f352b1'
def now(): return dt.datetime.now().astimezone().isoformat(timespec='seconds')
def sha(p): return hashlib.sha256(P(p).read_bytes()).hexdigest()
def load(p): return json.loads(P(p).read_bytes())
def put(name, d): (out/name).write_bytes((json.dumps(d,ensure_ascii=False,indent=2)+'\n').encode())
def git(*args): return sp.check_output(['git',*args]).strip().decode()
def receipt(i): return next(P('tmp').glob(f'acceptance-{i}-*/acceptance.json'))
receipts = {i:receipt(i) for i in [2873,2940,2998,2999,3000,3002]}
a,b,c,d,e,f = (load(p) for p in receipts.values())
assert sha(a['origin']) == a['originSha256']
assert sha(receipts[2998]) == d['candidate']['previousSha256']
assert sha(receipts[2999]) == e['reuse']['priorReceipt']
assert all(sha(receipts[i])==next(h for p,h in f['reuse'].items() if str(i) in p) for i in (2940,3000))
z=srv/'B16-2999-local-verified.zip'
assert sha(z)==e['reuse']['priorArchive']
with zipfile.ZipFile(z) as arc:
    assert len(arc.namelist())==490 and arc.testzip() is None
assert git('rev-parse',baseline)==baseline and git('rev-parse','HEAD:client/assets')==git('rev-parse',baseline+':client/assets')
cp=[P(x) for x in P('client/temp/qa-01a2c377/2927/local02/args').read_text().splitlines()[1].strip('"').split(';')]
dirs=[p for p in cp if p.is_dir()]
assert len(dirs)==5 and all(p.name=='classes' and p.is_relative_to((srv/'build/server').resolve()) for p in dirs)
assert len(cp)==101 and all(p.resolve().is_relative_to(srv.resolve()) and p.exists() for p in cp)
def verify():
    result={'base':baseline,'oldSourceCommit':release,'receipts':{p.as_posix():sha(p) for p in receipts.values()},
        'archive2999':sha(z),'original2873':sha(a['origin']),'files':{},'builds':{},'settings':{},'tools':{}}
    def check(m,base,count,h,exact=False):
        files=load(m)
        assert len(files)==count and sha(m)==h and all(sha(base/p)==v for p,v in files.items()),m
        if exact: assert set(files)=={p.relative_to(base).as_posix() for p in base.rglob('*') if p.is_file()}
        result['files'][str(m.as_posix())+' @ '+base.as_posix()]=[count,h]
    before,after=b['build'],e['inputs']
    check(old/'assets.json',legacy,340,before['artifacts'],True)
    check(old/'snapshot.json',old,637,before['manifest'])
    check(new/'tree4.json',current,340,after['finalTree'],True)
    check(new/'inputs4.json',P('.'),637,after['manifest'])
    assert sha(old/'build.log')==before['log'] and before['exit']==36 and not before['changed']
    for k,root,main,rev,base in [('old',legacy,before['main'],release,old),('new',current,after['main'],baseline,P('.'))]:
        assert sha(root/'assets/main/index.js')==main
        modules={}
        for module in ('game/session/GameApi.ts','game/session/AppRoot.ts','scene/GameBootstrap.ts','game/equip/EquipPanel.ts','scene/EquipPanelView.ts'):
            p='client/assets/scripts/'+module
            content=(base/p).read_bytes().replace(b'\r\n',b'\n')
            assert content==sp.check_output(['git','show',rev+':'+p]).replace(b'\r\n',b'\n')
            modules[module]=sha(base/p)
            if module.endswith('Bootstrap.ts'): assert b"const CLIENT_VERSION = '1.0.0'" in content
            if module.endswith('GameApi.ts'): assert (b"('/equip/instances')" in content)==(k=='old')
        result['builds'][k]={'root':root.as_posix(),'main':main,'commit':rev,'modules':modules}
    for base in [P('.'),srv/'build']:
        check(srv/'inputs.json',base,1162,f['inputs']['client/temp/qa-01a2c31d/2927/inputs.json @ .'][1])
    tree={p.relative_to(srv.resolve()).as_posix():sha(p) for folder in dirs for p in folder.rglob('*') if p.is_file()}
    jars=[sha(p) for p in cp if p.is_file()]
    r={'classesAndResources':len(tree),'jars':len(jars),'sha256':hashlib.sha256(json.dumps([tree,jars],sort_keys=True).encode()).hexdigest()}
    assert r==f['inputs']['runtime']
    result['runtime']=r
    result['settings']={v['id']:v['value'] for v in load('contract/config/global.json')['rows'] if v['id'] in d['scope']['settings']}
    assert result['settings']==d['scope']['settings']
    for p in [P('tools/lib')/name for name in ('cocos-click.mjs','guide-overlay.mjs','preview-server.mjs')]+[src/name for name in ('run.py','equip.mjs','EquipHost.java')]:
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
    syntax=call(node,'--check',src/'equip.mjs')
    compile_exit=call(java/'javac.exe','-proc:none','-encoding','UTF-8','@'+str(out/'cp'),'-d',classes,src/'EquipHost.java')
    rc=call(node,src/'equip.mjs',out,java/'java.exe') if syntax==compile_exit==0 else 1
after=verify()
put('end.json',dict(start=start,end=now(),syntax=syntax,javac=compile_exit,exit=rc,log=sha(out/'run.log'),beforeEqualsAfter=checks==after))
print((out/'run.log').read_text(encoding='utf8',errors='replace')[-1250:])
assert checks==after
sys.exit(rc)
