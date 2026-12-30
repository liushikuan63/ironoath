"""Check an exported probe result against the captured public API calls, separate A from B."""
import json,sys,hashlib
from pathlib import Path as P
def read(p):return json.loads(p.read_bytes())
def audit(path):
    branch=path.name
    view=path/'client/build/stage-summary-verify'
    evidence=read(view/'stage-challenge-receipt-evidence.json')
    case=read(path/'case.json')
    http=[json.loads(x) for x in (path/'http.jsonl').read_bytes().splitlines()]
    issues=[]
    def require(ok,key):
        if not ok:issues.append(key)
    def rows(p):return [x for x in http if x['path']==p]
    def data(p,i=0):return json.loads(rows(p)[i]['raw'])['data']
    a=branch=='A'
    player=case['player']
    require(case['exit']==0 and case['frontFree'] and case['log']==hashlib.sha256((path/'probe.log').read_bytes()).hexdigest(),'probe')
    require(evidence['branchAExecuted']==a and evidence['aChecksExecuted']==8*int(a) and not evidence['fullBranchIssues'] and not evidence['receiptIssues'],'coverage')
    require(evidence['requireFull']==a and evidence['backend']==case['env']['BACKEND_ORIGIN'] and evidence['deviceId']==case['env']['STAGE_SUMMARY_DEVICE']==http[0]['body']['deviceId'],'binding')
    require(all(x['status']==200 and x['code']==0 and x['player']==player for x in http[1:]) and player==http[0]['id'],'HTTP')
    require(len(rows('/stage/list'))==2 and data('/stage/list')['stages'][0]['unlocked'] and not data('/stage/list')['stages'][0]['attempted'],'unlocked')
    require(not data('/hero/list')['heroes'] and not any(x['main'] for x in data('/hero/list')['lineups']),'empty start')
    require(len(evidence['calls'])==len(evidence['receipts'])==len(data('/battle/reports')['reports'])==int(a) and data('/stage/list',1)['stages'][0]['attempted']==a,'activity')
    require(evidence.get('branch')==branch,'named branch')
    require(evidence.get('unlockFixture') is False,'unaltered unlock and lineup')
    clicks=evidence.get('clicks',[])
    require([x['node'] for x in clicks]==(['ChallengeButton','Choice-0'] if a else ['ChallengeButton']) and all(x['clicked'] and x['verified'] and any(at['insideCanvas'] and at['hitTest'] and at['roundTripOk'] for at in x['attempts']) for x in clicks),'real clicks')
    require((view/'stage-challenge-ready.png').exists() and (view/'stage-challenge-settled.png').exists() and (view/'stage-challenge-choice.png').exists()==a,'click screenshots')
    box=evidence.get('dialog',{})
    labels={x['name']:x['text'] for x in box.get('labels',[]) if x['active']}
    text=labels.get('SummaryText','')
    require(box.get('masked') and box.get('close') and text,'active settlement')
    if a:
        r,=evidence['receipts']
        post,=evidence['calls']
        d=json.loads(r['rawBody'])
        require(r['playerId']==player and r['method']=='POST' and r['status']==200 and r['code']==d['code']==0 and d['data']==r['data'] and not r['error'],'real receipt')
        require(json.loads(r.get('rawRequest','null'))==post,'raw request')
        require(post['requestId'].strip() and r['requestId']==post['requestId'] and post['requestId'] not in [x['body']['requestId'] for x in http if x['body']],'fresh id')
        hero=data('/gacha/draw')['results'][0]
        require(post['heroes']==[hero['heroId']]==[rows('/hero/lineup')[0]['body']['main']]==[data('/hero/list',-1)['lineups'][0]['main']] and hero['name'] in evidence.get('picker',{}).get('firstRowText',''),'lineup')
        require(post['units']==[{k:rows('/army/train')[0]['body'][k] for k in ['unitId','count']}]==[{k:u[k] for k in ['unitId','count']} for u in data('/army/list',-2)['units'] if u['count']>0],'troops')
        result=r['data']
        require(post['stageId']==r['stageId']==data('/stage/list')['stages'][0]['stageId']==result['progress']['stageId'] and result['progress']==data('/stage/list',1)['stages'][0]['progress'],'progress')
        require(result['reportId']==data('/battle/reports')['reports'][0]['reportId'] and len([x for x in http if x['path'].endswith('reportId='+result['reportId'])])==1,'same report')
        require(labels.get('SummaryTitle')==('挑战成功' if result['stars']['cleared'] else '挑战未通关') and str(result['progress']['stars'])+' 星（历史最好）' in text and '体力 应扣 %s / 实扣 %s'%(result['staminaCost'],result['staminaCharged']) in text,'outcome')
        require(data('/stamina')['current']-data('/stamina',1)['current']==result['staminaCharged'],'balance')
    else:
        require(labels.get('SummaryTitle')=='暂时无法操作' and '没有已编成的阵容' in text and not evidence.get('picker'),'no lineup')

    require([x['node'] for x in evidence.get('navigation',[])] in (['Nav-stage'],['Nav-more','Nav-stage']) and all(x['clicked'] and x['verified'] for x in evidence.get('navigation',[])),'stage entry')
    require(not evidence.get('unlockFixture') and data('/stage/list')['stages'][0]['stageId']=='stage_01_01','real stage')
    if box:
        mask=box['mask']
        for label in box['labels']:
            if not label['text']:continue
            b=label['box']
            require(label['active'] and mask['left']-.1<=b['left']<b['right']<=mask['right']+.1 and mask['bottom']-.1<=b['bottom']<b['top']<=mask['top']+.1,'mask')
        require(0<=box['card']['left']<box['card']['right']<=box['width'] and box['nav']['top']<=box['card']['bottom']<box['card']['top']<=box['height'],'card')
    if a:
        report=data('/battle/report?reportId='+result['reportId'])
        summary=data('/battle/reports')['reports'][0]
        require(report['reportId']==result['reportId'] and summary['opponentId']==post['stageId'] and summary['winner']==report['result']['winner'] and summary['won']==result['stars']['cleared'] and summary['totalRounds']==report['result']['totalRounds']==len(report['result']['rounds']),'report detail')
        require((result['staminaCharged']==0 and result['staminaCost']>0)==('本次未通关，体力已退回' in text),'refund')
        require(all(len(rows(p))==1 for p in ['/gacha/draw','/hero/lineup','/city/upgrade','/army/train']) and rows('/gacha/draw')[0]['body']['poolId']=='gacha_pool_newbie' and rows('/hero/lineup')[0]['body']['presetIndex']==0,'ordinary prep')
    require(all(x['path'] in ['/player/init','/gacha/draw','/hero/lineup','/city/upgrade','/army/train'] for x in http if x['body']),'public writes')
    from PIL import Image,ImageChops
    base=None
    for scene in (['ready','choice','settled'] if a else ['ready','settled']):
        file=view/('stage-challenge-'+scene+'.png')
        if not file.is_file():continue
        with Image.open(file) as pic:
            require(pic.size==(1280,592) and all(x[1]-x[0]>80 for x in pic.convert('RGB').getextrema()),scene)
            region=pic.convert('RGB').crop((250,70,1030,350))
            if scene=='ready':base=region
            else:require(base is not None and sum(ImageChops.difference(region,base).convert('L').histogram()[18:])>5000,'changed frame')
        ocr=path.parent/(branch+'-'+scene+'.png.ocr.txt')
        if ocr.is_file():
            words=ocr.read_text(encoding='utf-16' if ocr.read_bytes().startswith(b'\xff\xfe') else 'utf-8-sig')
            expected={'ready':['挑战','第1关'],'choice':['选择出战阵容',hero['name'] if a else ''],'settled':['挑战未通关','0星','体力应扣1/实扣0','体力已退回','返回关卡'] if a else ['暂时无法操作','请先在武将面板设置主将','返回关卡']}
            require(all(x in words for x in expected[scene]),'observed '+scene)
        else:issues.append('missing OCR '+scene)
    return issues
if __name__=='__main__':
    if not __debug__ or not sys.argv[1:]:raise SystemExit("Pass A and/or B evidence directories without -O")
    for path in sys.argv[1:]:
        issues=audit(P(path))
        print(path,issues)
        if issues:sys.exit(1)
