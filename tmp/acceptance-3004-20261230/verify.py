"""Offline regression gate. Run with Python 3 on one capture. A duplicate exits 1."""
from pathlib import Path
import json, hashlib, sys

def read(p):
    return json.loads(p.read_bytes())

def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def audit(p, r, stores):
    end, inputs, ocr = [read(p / f'{name}.json') for name in ('end','inputs','ocr')]
    assert end['syntax']==end['javac']==end['exit']==0 and end['beforeEqualsAfter']
    assert r['closed'] and r['shutdown']==dict(code=0,signal=None) and not r['blocked']
    x, = r['runs']
    assert x['ws']==x['bound']==len(x['boot'])==3 and not x['errors']
    assert x['origin'].startswith('http://127.0.0.1:') and r['api'].startswith('http://127.0.0.1:')
    assert x['preview']['disk']==inputs['build']['main'] and x['preview']['http']==x['preview']['ws']==1
    assert x['mains']==[x['preview']['expected']]*3
    pid=x['boot'][0]['player']
    assert len(pid)==64 and all(b['started'] and b['player']==pid and b['platform']=='web' for b in x['boot'])
    assert len(x['shots'])==len(ocr)==9
    for name,h in x['shots'].items():
        assert sha(p/name)==h==ocr[name]['sha'].lower()
        assert (ocr[name]['w'],ocr[name]['h'])==(1920,1080)
    for name,label in [('03-running','金币加速'),('06-ready','待收割'),('07-received','主城Lv3')]:
        assert label in ''.join(ocr[name+'.png']['lines'])
    rows=x['requests']
    def where(path):
        return [a for a in rows if a['path']==path]
    versions=where('/ops/app/version')
    logins=where('/player/init')
    assert len(logins)==len(versions)==3
    assert all(a['version']=='1.0.0' and not a['forceUpdate'] and a['policy']==dict(maxBatchSize=10,flushSeconds=10) for a in versions)
    assert all(a['sameDevice'] and a['player']==pid for a in logins)
    assert len(set(a['traceId'] for a in rows))==len(rows)
    for i,a in enumerate(rows):
        assert a['index']==i and a['traceId']==a['traceHeader'] and a['status']==200 and a['code']==0
        if not a['path'].startswith('/city/') and a['path']!='/ops/track/batch':
            continue
        assert a['player']==pid and a['file']==f'http-{i}.json'
        f=p/a['file']
        assert sha(f)==a['sha'] and a['bytes']==f.stat().st_size
        body=read(f)
        assert body['code']==0 and body['traceId']==a['traceId'] and body['serverNow']==a['serverNow']
        data=body['data']
        if a['path']=='/city/list':
            assert a['method']=='GET' and a['now']==data['serverNow'] and a['gold']==data['resources']['GOLD']
            assert [b for b in data['buildings'] if b['configId']=='main_city']==[a['main']]
        else:
            assert a['method']=='POST' and data==a['data'] and len(a['requestSha'])==64
    clicks=x['clicks']
    assert [c['node'] for c in clicks]==['Name','DetailUpgradeButton','DetailSpeedGoldButton','DetailUpgradeButton','DetailCollectButton']
    assert clicks[0]['opts']=={'within':'CityNameplates','labelPrefix':'主城'}
    for c in clicks:
        assert c['verified'] and c['clicked'] and c['phase'] in ('accelerate','manual')
        assert [t['type'] for t in c['pointer']]==['mousedown','mouseup']
        assert all(t['trusted'] and c['start']<=t['at']<=c['end'] and
                   all(abs(t[k]-c[k])<=1 for k in ('x','y')) for t in c['pointer'])
    actions=[a for a in rows if a['path'].startswith('/city/') and a['method']=='POST']
    assert [a['path'] for a in actions]==['/city/upgrade','/city/speedUp','/city/upgrade','/city/collect']
    for c,a in zip(clicks[1:],actions):
        assert c['path']==a['path'] and c['index']==a['index'] and c['start']<=a['at']<=a['done']
    start,fast,again,take=actions
    lists=where('/city/list')
    assert [a['phase'] for a in lists]==['idle']*2+['accelerate']*2+['manual']*2+['relogin-1']*2+['relogin-2']*2
    initial,running,two,second,three=lists[1:6]
    key='bld_main_city'
    assert all(a['main']['id']==key for a in lists)
    assert initial['main']['level']==1 and initial['main']['status']=='IDLE'
    for action,after,level in [(start,running,2),(again,second,3)]:
        assert action['body']==dict(configId='main_city',gridX=None,gridY=None)
        assert action['data']['level']==level and action['data']['buildingId']==key
        assert after['index']==action['index']+1 and after['main']['level']==level-1
        assert after['main']['finishAt']==action['data']['finishAt']>after['now']
        assert after['main']['status']=='UPGRADING'
    assert fast['body']==dict(buildingId=key,source='GOLD',itemId=None)
    assert fast['data']['finished'] and fast['data']['remainingSeconds']==0 and fast['data']['buildingId']==key
    assert running['gold']['current']-two['gold']['current']==100 and running['gold']['perHour']==0
    assert two['main']['lastFinishedAt']==start['data']['finishAt']-1000*fast['data']['reducedSeconds']<=two['now']
    assert two['main']['level']==2 and two['main']['status']=='IDLE'
    assert take['body']==dict(buildingId=key) and take['data']['collected']==[three['main']]
    assert three['main']['level']==3 and three['main']['status']=='IDLE'
    assert three['main']['lastFinishedAt']==again['data']['finishAt']<=take['data']['serverNow']
    assert all(a['main']==three['main'] for a in lists[6:])
    # Match as a multiset: clients can send two identical names within a batch.
    events=[]
    batches=where('/ops/track/batch')
    assert batches and len(stores)==8
    for b in batches:
        es=b['body']['events']
        assert 0<len(es)<=10 and b['body']['droppedBatches']==0
        assert b['data']==dict(accepted=len(es),failed=0)
        for j,e in enumerate(es):
            events.append(dict(batch=b['index'],position=j,traceId=b['traceId'],name=e['name'],
                               clientTs=e['ts'],params=e['params'],playerId=pid))
    assert len(x['checks'])==4
    windows=[]
    history=[]
    previous=0
    target={'building_upgrade_start','speedup_used','building_upgrade_finish','gather_collect'}
    for i,ck in enumerate(x['checks']):
        assert ck['phase']==['idle','manual','relogin-1','relogin-2'][i]
        assert ck['clicks']==[0,5,5,5][i] and ck['store']==2*i+1
        assert ck['at']-ck['start']>=10000 and ck['client']['pending']==ck['client']['inFlight']==0
        history.append(ck['client']['history'])
        s=stores[ck['store']]
        assert s['type'].endswith('.InMemoryTrackStore') and s['phase']==ck['phase']
        assert s['health']['truncatedEvents']==s['health']['clientDroppedBatches']==s['health']['pendingEvents']==0
        remaining=list(enumerate(s['rows']))
        expected=[e for e in events if e['batch']<ck['requests']]
        assert len(expected)==s['count']==len(remaining)
        for e in expected:
            match=[(n,z) for n,z in remaining if all(z[k]==e[k] for k in ('playerId','traceId','clientTs','name','params'))]
            assert match, e['name']
            idx,z=match[0]
            remaining.remove((idx,z))
            b=rows[e['batch']]
            assert e['clientTs']<=b['at'] and b['at']-1000<=z['serverTs']<=b['done']+1000
            e.update(serverTs=z['serverTs'],row=idx)
        delta=expected[previous:]
        windows.append(dict(phase=ck['phase'],elapsedMs=ck['end']-ck['start'],total=s['count'],
                            newCity=[e['name'] for e in delta if e['name'] in target]))
        previous=s['count']
    assert len(events)==previous and len(history)==4
    city=[e for e in events if e['name'] in target]
    finish=lambda level: ('building_upgrade_finish',dict(buildingId='main_city',level=str(level),offlineSec=''))
    opening=('building_upgrade_start',dict(buildingId='main_city'))
    assert [(e['name'],e['params']) for e in city[:6]]==[opening,('speedup_used',dict(target=key,source='GOLD')),
        finish(2),opening,('gather_collect',dict(buildingId=key,all='false')),finish(3)]
    for c,e,a in zip(clicks[1:],[city[j] for j in (0,1,3,4)],actions):
        assert c['start']<=e['clientTs']<=a['done']
    assert two['at']<=city[2]['clientTs']<=again['at'] and take['at']<=city[5]['clientTs']<logins[1]['at']
    assert not windows[0]['newCity'] and len(windows[1]['newCity'])==6
    for e in city[6:]:
        assert (e['name'],e['params'])==finish(3) and e['clientTs']>=logins[1]['at']
    correct=[{'since':history[0]['since'],'reported':a} for a in [[],*[ [key+':2',key+':3'] ]*3]]
    passed=len(city)==6 and history==correct
    return dict(passed=passed,main=x['preview'],player=pid,windows=windows,history=history,
                submitted=len(events),accepted=sum(b['data']['accepted'] for b in batches),
                batches=len(batches),failed=0,stored=previous,city=len(city),duplicates=len(city)-6,
                finishAt=three['main']['lastFinishedAt'],goldCost=100,seconds=fast['data']['reducedSeconds'],
                events=events)

if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Enable assertions')
    p=Path(sys.argv[1])
    result=audit(p,read(p/'run.json'),read(p/'store.json'))
    if len(sys.argv)>2:
        Path(sys.argv[2]).write_bytes((json.dumps(result,ensure_ascii=False,indent=2)+'\n').encode())
    print({k:v for k,v in result.items() if k not in ('events','windows','history','main','player')})
    sys.exit(0 if result['passed'] else 1)
