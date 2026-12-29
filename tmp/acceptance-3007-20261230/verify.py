"""Offline replay of paired, synthetic B16 mail captures. Requires Python 3 and Pillow."""
import hashlib
import json
from pathlib import Path
import sys
from PIL import Image

if not __debug__:
    raise RuntimeError('Use Python without -O to check assertions')

LIST, CLAIM, READ, DOT = '/mail/list', '/mail/claimAll', '/mail/read', '/social/reddot'
PATHS = (LIST, CLAIM, READ, DOT)
OLD = 'ed9d711bfbe7da549204cccdef11e95b7fa87c2dd6b34d270312d5469db62b91'
NEW = 'd23c7f945527238c0f8ef53993d5cd0ed3b482c4f590fda5002a6f35d403acb1'
GOLD = [{'type': 'RESOURCE', 'id': 'GOLD', 'count': 10, 'name': '金币'}]

def load(p):
    return json.loads(p.read_bytes())

def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def check_case(d, x, old, ocr):
    mode = x['mode']
    retry, lost = mode == 'retry', mode == 'lost'
    stale = old and lost
    errors = (['claim-not-reconciled'] if stale else []) + (['read-dot-stale'] if old else [])
    assert x['failures'] == errors and not x['errors']
    assert x['ws'] == x['bound'] == 1 and len(x['boot']) == 1
    assert x['boot'][0]['player'] == x['player'] and x['boot'][0]['started']
    assert x['preview']['disk'] == (OLD if old else NEW) and x['mains'] == [x['preview']['expected']]
    assert x['preview']['http'] == x['preview']['ws'] == 1
    assert x.get('expected503', 0) == int(retry)
    assert any('[net] retry /mail/claimAll 1' in w for w in x['warningTypes']) == retry
    assert x['seed']['rewardCount'] == 1
    acts = [('claim', 'ClaimAllButton'), ('disabled', 'ClaimAllButton'), ('read', 'MailRow'), ('reopen', 'Nav-mail')]
    if retry:
        acts.insert(0, ('refresh', 'Nav-mail'))
        acts.insert(3, ('read', 'Nav-mail'))
    if stale:
        acts.insert(1, ('manual-reload', 'Nav-mail'))
    assert [(c['phase'], c['node']) for c in x['clicks']] == acts
    for click in x['clicks']:
        assert click['verified'] and click['clicked']
        assert [p['type'] for p in click['pointer']] == ['mousedown','mouseup']
        assert all(p['trusted'] for p in click['pointer'])
        if click['phase'] != 'disabled':
            request = x['requests'][click['index']]
            assert request['phase'] == click['phase'] and request['at'] >= click['start']
            assert request['path'] == {'Nav-mail':LIST, 'MailRow':READ, 'ClaimAllButton':CLAIM}[click['node']]
    player = x['player']
    req = [y for y in x['requests'] if y['path'] in PATHS]
    wire = x['wire']
    cdp = [y for y in x['cdp'] if y['method'] != 'OPTIONS' and y['path'] in PATHS]
    assert all(y['player'] == player for y in req + wire)
    assert all(y['phase'] != 'disabled' for y in req)
    assert sorted(y['path'] for y in req) == sorted(y['path'] for y in cdp)
    if mode == 'normal':
        assert all(not y.get('rule') for y in cdp)
    else:
        assert len(x['ruleIds']) == 1 and x['ruleIds'][0]
        assert all(y.get('rule') == x['ruleIds'][0] and y['elapsed'] >= 390 for y in cdp)
    # The intercepted HTTP 503 never reaches Spring. The lost success never reaches fetch.
    responses = [y for y in wire if 'sent' in y]
    assert len(responses) == len([y for y in req if y['status'] == 200])
    for y in wire:
        if y.get('cut') == 'before-forward-503':
            assert retry and 'forward' not in y and y['path'] == CLAIM
            continue
        f = d / y['file']
        assert f.name == mode + '-http-' + str(y['seq']) + '.json' and f.parent == d
        assert sha(f) == y['sha'] and y['bytes'] == f.stat().st_size and y['status'] == 200
        body = load(f)
        assert body['code'] == y['code'] and body['traceId'] == y['trace']
        data = body['data']
        if y['path'] == DOT:
            node, = [v for v in data['nodes'] if v['key'] == 'mail']
            child, = [v for v in node['children'] if v['key'] == 'mail/unread']
            data = dict(parent=node['lit'], unread=child['lit'])
        assert data == y['result']
        if 'sent' in y:
            match, = [q for q in req if q.get('sha') == y['sha']]
            assert match['trace'] == y['trace'] and match['path'] == y['path'] and match['code'] == y['code']
            assert match['done'] >= y['sent'] >= y['replyAt']
    claims = [y for y in wire if y['path'] == CLAIM]
    delivered = [y for y in req if y['path'] == CLAIM]
    assert [y.get('code') for y in claims] == ([None,0] if retry else [0,1002] if lost else [0])
    assert [(y['status'], y.get('code')) for y in delivered] == ([(503,None),(200,0)] if retry else [(200,1002 if lost else 0)])
    assert all(y['key'] and y['requestSha'] and y['method'] == 'POST' for y in claims + delivered)
    assert len({(y['key'], y['requestSha']) for y in claims + delivered}) == 1
    if retry:
        assert claims[0]['cut'] == 'before-forward-503'
        assert delivered[1]['at'] > delivered[0]['done']
    if lost:
        assert claims[0]['cut'] == 'after-commit' and 'sent' not in claims[0]
        assert claims[0]['replyAt'] <= claims[0]['cutAt'] <= claims[1]['at']
    success, = [y for y in claims if y.get('code') == 0]
    assert success['result'] == dict(claimed=1, rewards=GOLD, failed=[])
    reads = [y for y in wire if y['path'] == READ]
    assert len(reads) == 1 and reads[0]['result']['unreadCount'] == 0
    assert reads[0]['result']['mailId'] == x['seed']['mailId']
    b = x['backend']
    for k, claimed, read in [('before',False,False), ('claimed',True,False), ('read',True,True)]:
        snap = b[k]['snapshot']
        letter, = snap['mails']
        assert letter['mailId'] == x['seed']['mailId'] and letter['rewards'] == GOLD
        assert letter['claimed'] is claimed and letter['read'] is read
        assert snap['claimedCount'] == int(claimed) and snap['unreadCount'] == int(not read)
        assert b[k]['badge'] == dict(parent=not read, unread=not read)
        assert b[k]['gold'] == b['before']['gold'] + 10 * claimed
    dots = [y for y in wire if y['path'] == DOT]
    assert [y['result'] for y in dots] == [b['before']['badge']] + ([] if old else [b['read']['badge']])
    if not old:
        assert dots[-1]['at'] >= reads[0]['replyAt'] and dots[-1]['sent'] <= x['states']['read']['at']
    lists = [y for y in wire if y['path'] == LIST]
    assert [v['result'] for v in lists] == [b[k]['snapshot'] for k in (
        ['before','before','claimed','claimed','read','read'] if retry else ['before','claimed','read','read'])]
    assert [y['phase'] for y in req if y['path'] == LIST] == (['boot','refresh','claim','read','read','reopen']
        if retry else ['boot','manual-reload' if stale else 'claim','read','reopen'])
    fresh = lists[2 if retry else 1]
    assert delivered[-1]['at'] <= claims[-1]['replyAt'] <= fresh['at']
    assert (fresh['sent'] <= x['states']['after-claim']['at']) == (not stale)
    holds = [y for y in wire if y.get('held')]
    assert len(holds) == 2 * int(retry)
    timings = []
    if retry:
        for late, write, updated, label in [(holds[0],claims[0],fresh,'after-stale'), (holds[1],reads[0],lists[-2],'read')]:
            old_response, = [y for y in req if y.get('sha') == late['sha']]
            new_response, = [y for y in req if y.get('sha') == updated['sha']]
            assert late['replyAt'] < write['at'] < updated['sent'] <= new_response['done'] <= late['sent']
            assert old_response['done'] <= x['states'][label]['at']
            timings.append(dict(heldMs=late['sent']-late['replyAt'], lateByMs=old_response['done']-new_response['done']))
        assert x['shots']['retry-after-claim.png'] == x['shots']['retry-after-stale.png']
    states = ['before','after-claim','read','reopen'] + (['after-stale'] if retry else ['manual'] if stale else [])
    assert set(x['states']) == set(states) and len(x['shots']) == len(states)
    pixels = {}
    for label in states:
        s = x['states'][label]
        name = mode+'-'+label+'.png'
        rec = ocr[name]
        assert sha(d/name) == x['shots'][name] == rec['sha'].lower()
        unread = label not in ('read','reopen')
        available = label == 'before' or (stale and label == 'after-claim')
        expected = f'1封·未读{int(unread)}·可领{int(available)}'
        assert expected == s['header'].replace(' ','') and expected in rec['lines']
        assert s['row'][0] == ('● ' if unread else '') + '本机邮件验收'
        assert s['row'][2] == ('可领取' if available else '已领取') and s['row'][2] in rec['lines']
        assert s['outcome'] == ('' if lost or label == 'before' else '已领取 1 封：金币 ×10')
        assert ('已领取1封：金币×10' in rec['lines']) == bool(s['outcome'])
        with Image.open(d/name) as im:
            assert im.size == (1920,1080)
            # Same camera and viewport. The mail tab is centered at (1072,1012).
            colors = im.convert('RGB').crop((1140,960,1180,1000)).getcolors(1600)
            pixels[label] = sum(count for count,c in colors if c == (214,60,50))
        assert s['dot'] == (old or unread)
        assert pixels[label] >= 300 if s['dot'] else pixels[label] == 0
    return dict(mode=mode, clicks=len(acts), http=sum('file' in y for y in wire), screens=len(states),
                faults=errors, gold=[b[k]['gold'] for k in ('before','claimed','read')],
                codes=[v.get('code','503 before forward') for v in claims], delayed=timings, redPixels=pixels,
                warnings=len(x['warningTypes']), expected503=x.get('expected503',0))

def verify(d, old):
    log, end, inputs = [load(d/f) for f in ['run.json','end.json','inputs.json']]
    assert end['beforeEqualsAfter'] and end['exit'] == int(old) and end['syntax'] == end['javac'] == 0
    assert end['log'] == sha(d/'run.log') and inputs['build']['main'] == (OLD if old else NEW)
    assert not log['blocked'] and log['closed'] and log['shutdown'] == {'code':0, 'signal':None}
    assert log['profile'] == dict(latency=400, downloadThroughput=50000, uploadThroughput=50000, connectionType='cellular3g')
    assert [x['mode'] for x in log['runs']] == ['normal','retry','lost']
    assert len({x['player'] for x in log['runs']}) == 3
    assert all(v['status'] == 200 and v['code'] == 0 for v in log['setup'])
    ocr = load(d/'ocr.json')
    results = [check_case(d,x,old,ocr) for x in log['runs']]
    assert sum(x['screens'] for x in results) == len(ocr)
    return results

if __name__ == '__main__':
    folder = Path(sys.argv[1])
    baseline = '--baseline' in sys.argv[2:]
    print(json.dumps(verify(folder, baseline), ensure_ascii=False, indent=2))
    # A reproduced pre-fix failure is evidence, never a green product run.
    sys.exit(int(baseline))
