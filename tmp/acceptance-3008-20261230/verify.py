"""Replay saved #3008 Web evidence. Python 3.10+ and Pillow. Known reds exit 1."""
import hashlib
import json
import sys
from pathlib import Path
from PIL import Image

if not __debug__:
    raise RuntimeError("Assertions must be enabled")

LIST = '/stage/list'
RESET = 'net::ERR_CONNECTION_RESET'
PROFILES = {
    'baseline01': 'd23c7f945527238c0f8ef53993d5cd0ed3b482c4f590fda5002a6f35d403acb1',
    'candidate01': '47e21ccaea8a7aa89b18b8ffd48d97ccc901ee657322b22a37d109ad39c95ef1',
    'candidate02': '586c7bec7397d256e2677eeb1ec87e56d7dcde71d19ea23cb74b9f9c287dcf88',
}


def load(p):
    return json.loads(Path(p).read_bytes())


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def check(d, x, ocr):
    cold = x['mode'] == 'cold'
    base = d.name == 'baseline01'
    leak = d.name == 'candidate01'
    player = x['player']
    failures = []
    if base:
        failures = ['reopen-no-list-after-click', 'reenter-no-list-after-click'] if cold else ['mixed-no-list-after-click']
    assert x['failures'] == failures and not x['errors']
    assert x['ws'] == x['bound'] == len(x['boot']) == 1
    assert x['boot'][0]['started'] and x['boot'][0]['player'] == player
    assert x['preview']['disk'] == PROFILES[d.name] and x['mains'] == [x['preview']['expected']]
    assert x['preview']['http'] == x['preview']['ws'] == 1
    tune, = [y['tuning'] for y in x['requests'] if 'tuning' in y]
    assert (tune['requestTimeoutMs'], tune['maxRetryAttempts']) == (5000, 3)
    assert [y['player'] for y in x['requests'] if y.get('sameDevice')] == [player]
    req = [y for y in x['requests'] if y['path'] == LIST]
    expected = [('boot', RESET)] * 4 if cold else [('boot', 0)]
    if not base:
        if cold:
            expected += [('reopen', 0), ('reenter', 0)]
        else:
            expected += [('mixed', RESET), ('mixed', 503), ('mixed', 0)]
            expected += [('exhaust', RESET)] * 4 + [('manual', 0), ('business', 2000), ('old', 0), ('new', 0)]
    assert [(r['phase'], r.get('failed', r.get('code', r.get('status')))) for r in req] == expected
    assert all(r['player'] == player and r['method'] == 'GET' for r in req + x['wire'])
    signals = [(w['phase'], w['text']) for w in x.get('warnings', []) if w['text'].startswith('[net]')]
    retry = [('boot', 3)] if cold else ([] if base else [('mixed', 2), ('exhaust', 3)])
    seq = []
    for phase, n in retry:
        seq.extend((phase, f'[net] retry {LIST} {i}') for i in range(1, n+1))
        if n == 3:
            seq.append((phase, f'[net] givenUp {LIST} 3'))
    assert signals == seq
    assert len(x.get('injectedErrors', [])) == sum('failed' in r or r.get('status') == 503 for r in req)
    cdp = [y for y in x['cdp'] if y['path'] == LIST and y['method'] != 'OPTIONS']
    assert len(x['ruleIds']) == 1 and x['ruleIds'][0]
    for r, c in zip(req, cdp, strict=True):
        if r.get('failed'):
            assert c['fail'] == RESET and 'done' not in r
        else:
            assert c['rule'] == x['ruleIds'][0] and c['elapsed'] >= 390
    bodies = {}
    replies = [r for r in req if not r.get('failed')]
    for r, w in zip(replies, x['wire'], strict=True):
        assert r['phase'] == w['phase']
        if r['status'] == 503:
            assert w['cut'] == '503' and 'forward' not in w
            continue
        f = d / w['file']
        j = load(f)
        assert r['status'] == w['status'] == 200 and f.stat().st_size == w['bytes']
        assert sha(f) == w['sha'] == r['sha']
        assert j['traceId'] == w['trace'] == r['trace'] and j['code'] == w['code'] == r['code']
        assert w['forward'] <= w['replyAt'] <= w['sent'] <= r['done']
        bodies[r['phase']] = j
        if r['code'] == 2000:
            assert j['msg'] == '玩家不存在' and j['data'] is None and not j['success']
            missing = j['detail'].split('：')[-1]
            assert missing.startswith('missing-') and hashlib.sha256(missing.encode()).hexdigest() == w['unknownSyntheticPlayer'] != player
        else:
            stages = j['data']['stages']
            assert j['success'] and len(stages) == len({s['stageId'] for s in stages}) == 50
            level = 2 if r['phase'] == 'new' else 1
            assert all(s['lockedReason'] == f'需主城5级，当前{level}级' for s in stages[:3])
    acts = []
    if cold:
        acts.append(('boot', 'SummaryCloseButton'))
    for phase in (['reopen', 'reenter'] if cold else ['mixed'] if base else ['mixed', 'exhaust', 'manual', 'business', 'old', 'new']):
        if phase == 'reenter':
            acts.append(('leave', 'Nav-city'))
        acts += [(phase, 'Nav-more'), (phase, 'Nav-stage')]
        if phase in ('exhaust', 'business'):
            acts.append((phase, 'SummaryCloseButton'))
    assert [(y['phase'], y['node']) for y in x['clicks']] == acts
    for y in x['clicks']:
        assert y['verified'] and y['clicked'] and [p['type'] for p in y['pointer']] == ['mousedown', 'mouseup']
        assert all(p['trusted'] and abs(y['x']-p['x']) <= 1 and abs(y['y']-p['y']) <= 1 for p in y['pointer'])
        if y['node'] == 'Nav-stage':
            if base:
                v = x['states'][y['phase']+'-missing']
                assert v['at'] - y['end'] >= tune['requestTimeoutMs'] and v['requests'] == y['index']
            else:
                first = next(r for r in req if r['phase'] == y['phase'])
                assert first['index'] == y['index'] and first['at'] >= y['start']
    labels = ['given-up', 'initial'] if cold else ['initial']
    if base:
        labels += ['reopen-missing', 'reenter-missing'] if cold else ['mixed-missing']
    else:
        labels += ['recovered', 'reentered'] if cold else ['retry', 'mixed-ok', 'exhausted', 'manual', 'rejected', 'new', 'late']
    assert list(x['states']) == labels and len(labels) == len(x['shots'])
    ui = {}
    for label in labels:
        state = x['states'][label]
        file = x['mode']+'-'+label+'.png'
        assert ocr[file]['sha'].lower() == sha(d/file) == x['shots'][file]
        with Image.open(d/file) as im:
            assert im.size == (1920, 1080)
            im.verify()
        pixels = ''.join(ocr[file]['lines'])
        assert state['visible'] and all(state[k] == v for k, v in state['after'].items() if k != 'notice')
        ui[label] = {k: state[k] for k in ('at', 'header', 'extra', 'summary', 'message', 'notice')}
        ui[label].update(png=file, noticeAfter=state['after']['notice'])
        if label in ['given-up', 'exhausted'] or (cold and label == 'initial'):
            assert '网络不通' in pixels and '暂时无法操作' in pixels and state['message'].startswith('网络不通')
            if label == 'given-up':
                assert '重试3次仍未接通' in pixels and '仍未接通' in state['notice']
            if label == 'initial':
                assert not state['notice']
        elif label in ['reopen-missing', 'reenter-missing']:
            assert not state['title'] and not state['message'] and '边境哨站' not in pixels
        elif label == 'rejected':
            j = bodies['business']
            assert state['summary'] == '暂时无法操作' and '暂时无法操作' in pixels
            assert state['message'] == j['detail' if leak else 'msg']
            if leak:
                assert '存档不存在' in pixels and 'missing-' in pixels
                failures.append('private-detail-visible')
            else:
                assert j['msg'] in pixels and 'missing-' not in pixels and '存档不存在' not in pixels
            assert state['at'] >= next(r['done'] for r in req if r['phase'] == 'business')
        else:
            phase = {'recovered':'reopen', 'reentered':'reenter', 'mixed-ok':'mixed', 'late':'new',
                     'initial':'boot', 'mixed-missing':'boot', 'retry':'boot'}.get(label, label)
            rows = bodies[phase]['data']['stages']
            first = rows[0]
            assert first['name'] in state['title'] and first['lockedReason'] == state['extra']
            assert pixels.count(first['lockedReason']) == 3 and '边境哨站' in pixels
            assert state['header'].startswith('关卡 50 个') and not state['summary']
            assert state['at'] >= next(r['done'] for r in req if r['phase'] == phase and r.get('code') == 0)
            if label == 'retry':
                assert '正在重试（第2次）' in pixels and '第 2 次' in state['notice']
            else:
                assert '关卡50个' in pixels and not state['notice']
    result = dict(mode=x['mode'], defects=failures, attempts=len(req), clicks=len(acts), screens=len(labels),
                  replies=len(bodies), http=[dict(phase=k, result=v) for k,v in expected], ui=ui)
    if not base and not cold:
        old, new = req[-2:]
        w = x['wire'][-2]
        assert w['held'] and w['replyAt'] < new['at'] < new['done'] <= ui['new']['at'] <= w['sent'] < old['done'] <= ui['late']['at']
        assert x['backend'] == {'before':1, 'after':2}
        assert ui['late']['extra'] == ui['new']['extra'] != bodies['old']['data']['stages'][0]['lockedReason']
        result['lateMs'] = old['done'] - new['done']
    return result


def verify(d):
    report, end, inputs, ocr = (load(d/f) for f in ['run.json','end.json','inputs.json','ocr.json'])
    assert end['exit'] == int(d.name == 'baseline01') and end['beforeEqualsAfter']
    assert end['syntax'] == end['javac'] == 0 and end['log'] == sha(d/'run.log')
    assert inputs['build']['main'] == PROFILES[d.name]
    assert report['closed'] and report['shutdown'] == {'code':0,'signal':None}
    assert not report['blocked'] and 'failure' not in report
    assert report['profile'] == dict(latency=400, downloadThroughput=50000, uploadThroughput=50000, connectionType='cellular3g')
    assert [x['mode'] for x in report['runs']] == ['cold','live']
    assert len({x['player'] for x in report['runs']}) == 2
    assert all(y['status'] == 200 and y['code'] == 0 for y in report['setup'])
    if d.name != 'baseline01':
        for path in ['/city/upgrade','/city/speedUp']:
            row, = [y for y in report['setup'] if y['path'] == path]
            assert row['player'] == report['runs'][1]['player']
    return [check(d,x,ocr) for x in report['runs']]


if __name__ == '__main__':
    results = verify(Path(sys.argv[1]))
    print(json.dumps(results, ensure_ascii=False))
    sys.exit(int(any(r['defects'] for r in results)))
