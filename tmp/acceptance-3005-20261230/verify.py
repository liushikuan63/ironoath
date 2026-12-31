"""Replay one local capture, with optional corruptions applied in memory only."""
from pathlib import Path
import hashlib, json, sys

def read(path):
    return json.loads(path.read_bytes())

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def player(key):
    return hashlib.sha256(key.encode()).hexdigest()

def audit(p, r, stores):
    end, inputs, ocr = [read(p / (f+'.json')) for f in ('end','inputs','ocr')]
    assert end['syntax']==end['javac']==end['exit']==0 and end['beforeEqualsAfter']
    assert r['closed'] and r['shutdown']==dict(code=0,signal=None) and not r['blocked'] and 'failure' not in r
    assert r['api'].startswith('http://127.0.0.1:') and all(t['code']==0 and t['status']==200 for t in r['setup'])
    assert len(ocr)==6 and len(r['runs'])==2 and len(stores)==12
    assert inputs['build']['main']=='ed9d711bfbe7da549204cccdef11e95b7fa87c2dd6b34d270312d5469db62b91'
    assert inputs['policy']==dict(TRACK_BATCH_MAX_SIZE=10, TRACK_BATCH_FLUSH_SECONDS=10)
    assert r['trained']==[1,1] and r['cancelled']==dict(army=[1,1],rallies=[])
    key=r['rallyId']
    first,=r['joined']['rallies']
    leader=player(first['initiatorId'])
    member,=[player(a) for a in first['members'] if player(a)!=leader]
    assert leader!=member
    def roster(v,players,status='PREPARING'):
        assert v['rallyId']==key and v['status']==status and v['scope']=='SQUAD'
        assert v['joinedCount']==v['totalTroops']==len(v['members'])==len(players)
        assert player(v['initiatorId'])==leader and {player(a) for a in v['members']}==players
    for stage in ('joined','rejoined','exited'):
        solo=stage=='exited'
        assert r[stage]['army']==[0,int(solo)]
        row,=r[stage]['rallies']
        roster(row,{leader} if solo else {leader,member})
    events,windows=[],[]
    traces=set()
    batches=0
    for i,(action,pid,label) in enumerate([('quit',member,'退出'),('cancel',leader,'取消集结')]):
        x=r['runs'][i]
        path='/rally/'+action
        assert x['action']==path and x['player']==pid and not x['errors']
        assert x['origin'].startswith('http://127.0.0.1:') and x['ws']==x['bound']==1
        assert x['preview']['disk']==inputs['build']['main'] and x['preview']['http']==x['preview']['ws']==1
        assert x['mains']==[x['preview']['expected']]
        boot,=x['boot']
        assert boot['started'] and boot['platform']=='web' and boot['player']==pid
        for state in ['idle','before','after']:
            name=f'{action}-{state}.png'
            assert sha(p/name)==x['shots'][name]==ocr[name]['sha'].lower()
            assert (ocr[name]['w'],ocr[name]['h'])==(1920,1080)
        assert '2/2' in ''.join(ocr[action+'-before.png']['lines'])
        assert ('已退出集结' if not i else '已取消集结') in ''.join(ocr[action+'-after.png']['lines'])
        taps=x['clicks']
        assert [c['node'] for c in taps][-4:]==['Tab_rally','Tab_squad','Tab_rally','ActionButton']
        for c in taps:
            assert c['verified'] and c['clicked'] and any(a['hitTest'] and a['roundTripOk'] and a['insideCanvas'] for a in c['attempts'])
            assert [e['type'] for e in c['pointer']]==['mousedown','mouseup']
            assert all(e['trusted'] and abs(e['x']-c['x'])<1 and abs(e['y']-c['y'])<1 for e in c['pointer'])
        tap=taps[-1]
        views=[v['ui']['rows'] for v in x['controls'] if 'ui' in v]
        assert len(views)==2 and all([row['text'] for row in rows]==[label] for rows in views)
        assert tap['opts']==dict(uuid=views[-1][0]['uuid'],within='social')
        assert [a['text'] for a in x['after']['rows']]==([] if i else ['加入'])
        rows=x['requests']
        assert len({a['traceId'] for a in rows})==len(rows)
        for j,a in enumerate(rows):
            assert a['index']==j and a['traceId']==a['traceHeader'] and a['status']==200 and a['code']==0
            if not a['path'].startswith('/rally/') and a['path']!='/ops/track/batch': continue
            assert a['player']==pid and a['file']==f'{action}-http-{j}.json'
            f=p/a['file']
            assert sha(f)==a['sha'] and f.stat().st_size==a['bytes']
            raw=read(f)
            assert raw['traceId']==a['traceId'] and raw['code']==0 and raw['serverNow']==a['serverNow'] and raw['data']==a['data']
            if a['method']=='POST': assert len(a['requestSha'])==64
        version,=[a for a in rows if a['path']=='/ops/app/version']
        login,=[a for a in rows if a['path']=='/player/init']
        assert version['version']=='1.0.0' and not version['forceUpdate'] and version['policy']==dict(maxBatchSize=10,flushSeconds=10)
        assert login['sameDevice'] and login['player']==pid
        write,=[a for a in rows if a['path'] in ('/rally/quit','/rally/cancel')]
        assert write['path']==path and write['method']=='POST' and write['index']==tap['index']
        assert write['body']['rallyId']==key and write['body']['requestId']
        if not i: assert write['body']['troops']==[] and write['body']['heroes'] is None
        roster(write['data']['rally'],{leader,member} if i else {leader},'CANCELLED' if i else 'PREPARING')
        lists=[a for a in rows if a['path']=='/rally/list']
        assert len(lists)==3 and all(a['method']=='GET' for a in lists)
        for a in lists[:2]:
            assert a['index']<write['index']
            v,=a['data']['rallies']
            roster(v,{leader,member})
        assert lists[2]['index']>write['index']
        if i: assert not lists[2]['data']['rallies']
        else: roster(lists[2]['data']['rallies'][0],{leader})
        queue=x['inQueue']
        assert queue['pending']==1 and queue['inFlight']==0
        draft,=queue['events']
        assert draft['name']=='rally_'+action and draft['params']==dict(rallyId=key)
        assert tap['start']<=draft['ts']<=x['held']<=queue['at']<=x['released']<=write['done']
        baseline=len(events)
        sent=[]
        for b in rows:
            if b['path']!='/ops/track/batch': continue
            assert b['traceId'] not in traces and b['method']=='POST'
            traces.add(b['traceId'])
            batch=b['body']['events']
            assert 0<len(batch)<=10 and b['body']['droppedBatches']==0
            assert b['data']==dict(accepted=len(batch),failed=0)
            for e in batch:
                sent.append(dict(batch=b['index'],traceId=b['traceId'],name=e['name'],
                                 clientTs=e['ts'],params=e['params'],playerId=pid))
        target,=[e for e in sent if e['name'].startswith(('rally_','social_'))]
        assert target['name']==draft['name'] and target['params']==draft['params'] and target['clientTs']==draft['ts']
        assert rows[target['batch']]['phase']==action
        assert [ck['phase'] for ck in x['checks']]==['switch',action,'idle-after']
        for j,ck in enumerate(x['checks']):
            phase=action+'-'+ck['phase']
            assert ck['store']==6*i+2*j+1 and ck['client']['at']-ck['start']>=10000
            assert ck['client']['pending']==ck['client']['inFlight']==0 and not ck['client']['events']
            first,last=stores[ck['store']-1:ck['store']+1]
            expected=[e for e in sent if e['batch']<ck['requests']]
            assert (target in expected)==(j>0)
            for s in (first,last):
                assert s['type'].endswith('.InMemoryTrackStore') and s['phase']==phase
                assert s['health']['truncatedEvents']==s['health']['clientDroppedBatches']==0
                assert s['count']==baseline+len(s['rows'])
                assert s['count']+s['health']['pendingEvents']==baseline+len(expected)
            assert last['health']['pendingEvents']==0
            # recentOf is per player. eventCount includes the other player too.
            remaining=list(last['rows'])
            for event in expected:
                b=rows[event['batch']]
                match=[z for z in remaining if all(z[k]==event[k] for k in ('traceId','playerId','clientTs','name','params'))]
                assert match, event['name']
                z=match[0]
                remaining.remove(z)
                assert event['clientTs']<=b['at'] and b['at']-1000<=z['serverTs']<=b['done']+1000
            assert not remaining
            windows.append(dict(phase=phase,all=last['count'],player=len(expected),firstPending=first['health']['pendingEvents']))
        assert len(expected)==len(sent)
        events.extend(sent)
        batches+=len(set(e['batch'] for e in sent))
    assert stores[-1]['count']==len(events) and stores[-1]['health']['flushedBatches']==batches
    return dict(accepted=len(events),stored=len(events),batches=batches,windows=windows,
                rally=[{k:e[k] for k in ('name','traceId','clientTs')} for e in events if e['name'].startswith('rally_')])

def verify(p):
    def capture():
        return read(p/'run.json'),read(p/'store.json')
    summary=audit(p,*capture())
    negatives=[]
    for case in ('missing','duplicate','other-player','wrong-trace','wrong-id','opposite','dropped','untrusted','late','wrong-button'):
        r,s=capture()
        x=r['runs'][0]
        last=s[5]['rows']
        z,=[e for e in last if e['name']=='rally_quit']
        if case=='missing': last.remove(z)
        if case=='duplicate': last.append(z)
        if case=='other-player': z['playerId']=r['runs'][1]['player']
        if case=='wrong-trace': z['traceId']='other'
        if case=='wrong-id': z['params']['rallyId']='other'
        if case=='opposite': z['name']='rally_cancel'
        if case=='dropped': s[3]['health']['clientDroppedBatches']=1
        if case=='untrusted': x['clicks'][-1]['pointer'][0]['trusted']=False
        if case=='late': x['inQueue']['at']=x['released']+1
        if case=='wrong-button': x['controls'][-1]['ui']['rows'][0]['text']='取消集结'
        try: audit(p,r,s)
        except AssertionError: negatives.append(case)
        else: raise AssertionError('false green '+case)
    return dict(**summary,rejected=negatives)

if __name__=='__main__':
    if not __debug__: raise RuntimeError('Assertions required')
    print(json.dumps(verify(Path(sys.argv[1])),ensure_ascii=False,indent=2))
