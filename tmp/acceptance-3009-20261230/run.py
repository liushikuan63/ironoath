"""Run from release root, with a fresh relative directory under client/temp. Only synthetic loopback accounts."""
import hashlib,json,os,shutil,socket,subprocess as sp,sys,threading,time,uuid,zipfile
from pathlib import Path as P
from http.client import HTTPConnection
from urllib.parse import quote
base='39d5d98dcf66bb039d3d1ddd5737ced9969dfe6a'
prior=P('client/temp/stage-web-01a2c43a')
archive=prior/'B16-3008-local.zip'
receipt=P('tmp/acceptance-3008-20261230/acceptance.json')
srv=P('client/temp/qa-01a2c31d/2927')
probe=P('tools/verify-stage-summary-runtime.mjs').resolve()
web=prior/'final'
out=P(sys.argv[1]).resolve()
assert not out.exists() and out.is_relative_to(P('client/temp').resolve()) and not sys.flags.optimize
out.mkdir()
def load(p):return json.loads(P(p).read_bytes())
def sha(p):return hashlib.sha256(P(p).read_bytes()).hexdigest()
def save(p,d):p.write_bytes((json.dumps(d,ensure_ascii=False,indent=2)+'\n').encode())
def verify():
    assert sha(receipt)=='2039bdc11e721fa7aa75f5a5f9d694332094d96b6c7a6a1af26cf33eef35c66a'
    a=load(receipt)
    assert sha(archive)==a['archive']['sha256']
    with zipfile.ZipFile(archive) as z:
        m=json.loads(z.read('sha256.json'))
        assert len(m)==128 and len(z.namelist())==129 and all(hashlib.sha256(z.read(k)).hexdigest()==v for k,v in m.items())
    for f,h in a['source'].items():assert sha(f)==h,f
    checks=a['inputs']['inputs']
    for manifest,root,key in [(web/'inputs.json',P('.'),'.'),(web/'tree.json',web/'candidate/client/build/web-mobile','web'),(srv/'inputs.json',P('.'),'server .')]:
        m=load(manifest)
        assert [len(m),sha(manifest)]==checks[key]
        if key=='web':assert set(m)=={p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()}
        for f,h in m.items():assert sha(root/f)==h,f
    for f in ('cocos-click.mjs','guide-overlay.mjs','preview-server.mjs'):
        assert sha(P('tools/lib')/f)==a['inputs']['tools'][f]
    cp=[P(x) for x in P('client/temp/qa-01a2c377/2927/local02/args').read_text().splitlines()[1].strip('"').split(';')]
    assert len(cp)==101 and all(p.resolve().is_relative_to(srv.resolve()) and p.exists() for p in cp)
    tree={p.relative_to(srv.resolve()).as_posix():sha(p) for folder in cp if folder.is_dir() for p in folder.rglob('*') if p.is_file()}
    jars=[sha(p) for p in cp if p.is_file()]
    runtime=dict(classesAndResources=len(tree),jars=len(jars),sha256=hashlib.sha256(json.dumps([tree,jars],sort_keys=True).encode()).hexdigest())
    assert runtime==a['inputs']['runtime']
    host=P('tmp/acceptance-3004-20261230/CityHost.java')
    assert sha(host)==a['inputs']['tools'][host.name]
    return dict(base=base,archive=sha(archive),files=128,inputs=checks,runtime=runtime,probe=sha(probe),host=sha(host)),cp,host
inputs,cp,host=verify()
save(out/'inputs.json',inputs)
java=P('D:/Java/jdk/microsoft-jdk-17/bin')
node='D:/Java/nodejs/node20.13.0/node.exe'
env={k:v for k,v in os.environ.items() if k.upper() in ('PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','PROGRAMDATA','LOCALAPPDATA','USERPROFILE','APPDATA','PROCESSOR_ARCHITECTURE','PROGRAMFILES','PROGRAMFILES(X86)','SYSTEMDRIVE')}
env.update(IRONOATH_DEV_CITY_LEVEL='5',TEMP=str(out),TMP=str(out),NO_PROXY='127.0.0.1,localhost')
classes=out/'classes'
classes.mkdir()
(out/'cp').write_text('-cp\n"'+';'.join(p.as_posix() for p in cp+[classes])+'"\n',encoding='utf8')
sp.run([node,'--check',probe],env=env,check=True)
sp.run([java/'javac.exe','-proc:none','-encoding','UTF-8','@'+str(out/'cp'),'-d',classes,host],env=env,check=True)
shutil.copytree('contract/config',out/'config')
def api(path,body=None):
    conn=HTTPConnection('127.0.0.1',port,timeout=12)
    payload=json.dumps(dict(requestId=uuid.uuid4().hex,**body),ensure_ascii=False).encode() if body is not None else None
    headers={'Content-Type':'application/json'}
    if player:headers['X-Player-Id']=player
    conn.request('POST' if payload else 'GET',path,body=payload,headers=headers)
    res=conn.getresponse()
    raw=res.read()
    conn.close()
    obj=json.loads(raw)
    # Keep readbacks and synthetic gameplay requests. Login returns a session, so retain only the player binding.
    row=dict(path=path,player=player,status=res.status,code=obj['code'],body=json.loads(payload) if payload else None)
    if path=='/player/init':row['id']=obj.get('data',{}).get('playerId')
    else:row['raw']=raw.decode()
    with (root/'http.jsonl').open('ab') as log:log.write((json.dumps(row,ensure_ascii=False)+'\n').encode())
    print(branch,path,res.status,obj['code'],flush=True)
    assert res.status==200 and obj['code']==0,(path,obj.get('msg'),obj.get('detail'))
    return obj['data']
def prepare():
    roster=api('/hero/list')
    assert not roster['heroes'] and not any(i['main'] for i in roster['lineups'])
    assert next(b for b in api('/city/list')['buildings'] if b['configId']=='main_city')['level']==5
    if branch=='B':return
    api('/gacha/draw',dict(poolId='gacha_pool_newbie',count=1))
    hero=api('/hero/list')['heroes'][0]['heroId']
    api('/hero/lineup',dict(presetIndex=0,main=hero,sub1=None,sub2=None))
    assert api('/hero/list')['lineups'][0]['main']==hero
    def city():return api('/city/list')['buildings']
    buildings=city()
    for name,level in [('barracks',1)]:
        coords={}
        if name=='barracks':
            assert not any((b['gridX'],b['gridY'])==(1,1) for b in buildings)
            coords=dict(gridX=1,gridY=1)
        u=api('/city/upgrade',dict(configId=name,**coords))
        wait=max(0,u['finishAt']/1000-time.time())
        print('wait',name,wait,flush=True)
        assert wait<300
        time.sleep(wait+0.4)
        buildings=city()
        assert any(b['configId']==name and b['level']==level and all(b[k]==v for k,v in coords.items()) for b in buildings)
    unit=next(u for u in api('/army/list')['units'] if u['unlocked'] and u['type']=='INFANTRY')
    job=api('/army/train',dict(unitId=unit['unitId'],count=1))
    assert 0<job['remainingSeconds']<=90
    time.sleep(job['remainingSeconds']+.25)
    for _ in range(40):
        if any(u['unitId']==unit['unitId'] and u['count']==1 for u in api('/army/list')['units']):break
        time.sleep(2)
    else:raise TimeoutError('training')
def run():
    global player,root
    player=None
    root=out/branch
    root.mkdir()
    device='stage-'+uuid.uuid4().hex[:22]
    player=api('/player/init',dict(deviceId=device,nickName='关卡验收'+branch,clientTime=int(time.time()*1000),wxCode=''))['playerId']
    prepare()
    first=api('/stage/list')['stages'][0]
    assert first['unlocked'] and not first['attempted'],first
    api('/stamina')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        front=sock.getsockname()[1]
    shutil.copytree(web/'candidate/client/build/web-mobile',root/'client/build/web-mobile')
    params=dict(BACKEND_ORIGIN=url,STAGE_PORT=str(front),STAGE_SUMMARY_DEVICE=device,STAGE_SUMMARY_REQUIRE_FULL=str(int(branch=='A')))
    detail=dict(player=player,env=params,probe=sha(probe))
    save(root/'case.json',detail)
    with (root/'probe.log').open('xb') as log:
        rc=sp.run([node,probe],cwd=root,env={**env,**params},stdout=log,stderr=sp.STDOUT,timeout=180).returncode
    detail.update(exit=rc,log=sha(root/'probe.log'),frontFree=free(front))
    save(root/'case.json',detail)
    print('probe exit',rc,flush=True)
    after=api('/stage/list')['stages'][0]
    reports=api('/battle/reports')['reports']
    for r in reports:api('/battle/report?reportId='+quote(r['reportId']))
    api('/army/list')
    api('/stamina')
    assert len(reports)==int(branch=='A') and after['attempted']==(branch=='A')
    return rc
def free(n):
    with socket.socket() as s:return s.connect_ex(('127.0.0.1',n))!=0
args=[java/'java.exe','-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+str(out),'@'+str(out/'cp'),'CityHost','--server.address=127.0.0.1','--server.port=0','--spring.profiles.active=dev','--ironoath.storage=memory','--ironoath.config-dir='+str(out/'config'),'--server.compression.enabled=false','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/unused']
proc=sp.Popen(args,cwd=out,env=env,stdout=sp.PIPE,stderr=sp.STDOUT,stdin=sp.PIPE)
state=dict(pid=proc.pid,started=time.time(),profile='dev memory 1x, IRONOATH_DEV_CITY_LEVEL=5',stopped=False)
port=None
def read():
    for line in proc.stdout:
        if line.strip()==b'WEB_STOPPED':state['stopped']=True
try:
    for ln in proc.stdout:
        if ln.startswith(b'WEB_READY='):
            port=int(ln.split(b'=')[1])
            url='http://127.0.0.1:'+str(port)
            break
        if b'Exception' in ln or b'ERROR' in ln:print(ln[:220])
    else:raise RuntimeError('server not ready')
    thread=threading.Thread(target=read,daemon=True)
    thread.start()
    state['backend']=url
    save(out/'start.json',state)
    codes=[]
    for branch in sys.argv[2:]:
        assert branch in ('A','B')
        codes.append(run())
    sys.exit(max(codes))
finally:
    proc.stdin.close()
    try:proc.wait(timeout=20)
    except sp.TimeoutExpired:proc.terminate();proc.wait(timeout=10)
    if port:thread.join(5)
    state.update(ended=time.time(),serverExit=proc.returncode,portFree=free(port) if port else None)
    save(out/'end.json',state)
    state['stable']=inputs==verify()[0]
    save(out/'end.json',state)
    print(state,flush=True)
    assert state['stable'] and state['stopped'] and state['portFree'] and proc.returncode==0
