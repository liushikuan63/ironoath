"""Offline verifier for the #3003 evidence archive. Run only against a fresh extraction."""
import hashlib
import json
import re
from pathlib import Path
from urllib.parse import urlsplit

if not __debug__:
    raise RuntimeError("Verification requires Python assertions")
here = Path(__file__).resolve().parent

def raw(file):
    return (here / file).read_bytes()

def read(file):
    return json.loads(raw(file))

def digest(file):
    return hashlib.sha256(raw(file)).hexdigest()

files = read('SHA256.json')
assert set(files) == {p.relative_to(here).as_posix() for p in here.rglob('*')
                      if p.is_file() and p != here / 'SHA256.json'}
for path, expected in files.items():
    assert digest(path) == expected, path

for stop in read('stopped.json'):
    prefix = stop['folder'] + '/'
    run = read(prefix + 'run.json')
    end = read(prefix + 'end.json')
    inp = read(prefix + 'inputs.json')
    assert end['beforeEqualsAfter'] and end['syntax'] == end['javac'] == 0
    assert end['log'] == digest(prefix + 'run.log')
    # web01 returned on EOF before the seed command and skipped the final marker.
    assert run['closed'] == (prefix == 'web02/') and run['shutdown'] == {'code': 0, 'signal': None}
    assert stop['pid'] == run['pid'] and not stop['live'] and stop['listening'] == []
    urls = [run['api']] + [x['origin'] for x in run['runs']]
    assert [urlsplit(u).port for u in urls] == stop['ports']
    assert all(urlsplit(u).hostname == '127.0.0.1' for u in urls)
    assert inp['tools']['run.py'] == digest('run.py')
    for name in ('EquipHost.java', 'equip.mjs'):
        assert inp['tools'][name] == digest(('web01/' if prefix == 'web01/' else '') + name)

bad = read('web01/run.json')['runs'][0]
assert read('web01/end.json')['exit'] == 1 and not bad['clicks']
assert 'Timeout 12000ms exceeded' in raw('web01/run.log').decode()
assert bad['shots']['old-failure.png'] == digest('web01/old-failure.png')
assert '暂无武将' in str(read('web01/winocr.json'))
assert not any(y['path'] == '/equip/instances' for y in bad['requests'])

def web(name):
    return read('web02/' + name + '.json')

a, r, inp = read('comparison.json'), web('run'), web('inputs')
assert web('end')['exit'] == 0 and not r['blocked']
assert a['base'] == inp['base'] and a['inputs'] == inp
assert a['evidence'] == {p:h for p,h in files.items() if p not in ('comparison.json','verify.py')}
assert sorted(v[0] for v in inp['files'].values()) == [340,340,637,637,1162,1162]
assert inp['builds']['old']['main'] != inp['builds']['new']['main']
assert inp['settings'] == {'BAG_INITIAL_CAPACITY':100,'PERF_PAYLOAD_MAX_BYTES':20480,
                            'RELEASE_LATEST_VERSION':'1.0.0','RELEASE_MIN_SUPPORTED_VERSION':'1.0.0',
                            'RELEASE_GRAY_PERCENT':'0.05'}
limit = inp['settings']['PERF_PAYLOAD_MAX_BYTES']
store = web('store')
assert len(store) == 5 and all(state == store[0] for state in store)
expected = store[0]
cycle = ['eq_iron_sword','eq_xuanwu_wall_charm','eq_pojun_tiger_tally','eq_wenqu_lighthorse']
assert [y['equipId'] for y in expected] == cycle * 25
assert len({y['uid'] for y in expected}) == 100 and all(not y['worn'] for y in expected)
assert r['seed']['status'] == 200 and r['seed']['code'] == 0
assert [x['id'] for x in r['runs']] == ['old','new']
ocr = web('winocr')
traces, results = set(), []
for x in r['runs']:
    name = x['id']
    new = name == 'new'
    assert not x['errors'] and x['deviceMatches'] and x['ws'] == x['bound'] == 1
    assert x['preview']['disk'] == inp['builds'][name]['main']
    assert x['preview']['http'] == x['preview']['ws'] == 1
    assert x['mains'] == [x['preview']['expected']]
    assert x['boot'] == [dict(started=True, platform='web', clientVersion='1.0.0', player=r['seed']['player'])]
    assert not x['before']['active'] and not x['before']['rows']
    click, = x['clicks']
    assert click['node'] == 'ArmoryButton' and click['clicked'] and click['verified']
    assert any(t['hitTest'] and t['insideCanvas'] and t['roundTripOk'] for t in click['attempts'])
    version, login, gift, *pages = x['requests']
    assert all(y['code'] == 0 and y['status'] == 200 for y in x['requests'])
    assert version['path'] == '/ops/app/version' and version['method'] == 'POST'
    assert version['latest'] == version['clientVersion'] == '1.0.0'
    assert version['forceUpdate'] is False and version['nullPlayer']
    assert version['networkEnd'] <= login['networkStart'] < login['networkEnd'] <= x['clickAt']
    assert login['path'] == '/player/init' and login['method'] == 'POST' and login['sameDevice']
    assert login['player'] == r['seed']['player'] and gift['popup'] is False
    assert len(pages) == (2 if new else 1)
    items, sizes = [], []
    last = x['clickAt']
    for i, p in enumerate(pages):
        assert p['networkStart'] >= last and p['networkEnd'] >= p['networkStart']
        last = p['networkEnd']
        assert p['path'] == '/equip/instances' and p['method'] == 'GET'
        assert p['file'] == f'{name}-{i}.json' and p['matchedTrace'] and p['accountHeaderMatches']
        assert p['encoding'] == 'identity' and p['type'] == 'application/json'
        f = 'web02/' + p['file']
        body = raw(f)
        assert len(body) == p['bytes'] and digest(f) == p['sha']
        sizes.append(len(body))
        env = json.loads(body.decode('utf-8'))
        assert set(env) == {'code','msg','data','traceId','serverNow','detail','success'}
        assert env['code'] == 0 and env['success'] is True and env['serverNow'] > 0
        assert env['traceId'] and env['traceId'] not in traces
        traces.add(env['traceId'])
        data = env['data']
        assert data['serverNow'] > 0 and len(data['instances']) == p['items'] > 0
        if new:
            assert len(body) <= limit
            assert set(data) == {'serverNow','instances','offset','snapshot','totalCount'}
            assert data['totalCount'] == p['total'] == 100 and data['offset'] == p['offset'] == len(items)
            snap = pages[0]['snapshot']
            assert re.fullmatch('[a-f0-9]{64}',snap) and data['snapshot'] == p['snapshot'] == snap
            assert p['query'] == ('?paged=true' if i == 0 else f'?offset={len(items)}&paged=true&snapshot={snap}')
        else:
            assert len(body) > limit and not p['query'] and set(data) == {'serverNow','instances'}
        items.extend(data['instances'])
    assert sizes == ([20415,6316] if new else [26355])
    assert [y['items'] for y in pages] == ([77,23] if new else [100])
    assert len(items) == 100
    for obj, saved in zip(items,expected,strict=True):
        assert {k:obj[k] for k in ('uid','equipId','forgeLevel')} == {k:v for k,v in saved.items() if k != 'worn'}
        assert obj['wornByHeroId'] is None
    changes = x['frames']['changes']
    assert [c['count'] for c in changes] == [-1,100] and changes[-1]['at'] >= last
    view = web(name + '-ui')
    assert view['active'] and view['summary'] == '已装备 0 / 共 100 件'
    assert view['cache'] == items and view['rowKeys'] == view['forgeKeys'] == [i['uid'] for i in items]
    assert [y['uid'] for y in view['rows']] == view['rowKeys']
    labels = ['关闭','装 备','给 卫无咎 换装',view['summary']]
    for row, obj in zip(view['rows'], items, strict=True):
        assert all(row[k] == obj[k] for k in ('uid','name','slot','canForge'))
        assert row['rarityText'] == obj['rarity'] and not row['worn']
        assert row['costText'] == f"强化消耗 铁矿 {obj['nextCostIron']}"
        labels.extend([row['name']+'  '+row['rarityText'],row['slotText']+' · '+row['forgeText'],
                       row['statsText'],row['actionText'],row['costText'],row['reasonText'] or '强化'])
    assert view['labels'] == labels
    scroll = x['scroll']
    assert scroll[0]['offset'] == 0 and scroll[-1]['offset'] == scroll[0]['max'] > 0
    assert all(j['offset'] > i['offset'] for i,j in zip(scroll,scroll[1:]))
    for pos, text in [('top','已装备0/共100件'),('tail','文曲轻马SR')]:
        file = name + '-' + pos + '.png'
        h = digest('web02/' + file)
        assert h == x['shots'][file]
        scan = ocr[h.upper()]
        assert (scan['w'],scan['h']) == (1920,1080) and text in str(scan['lines'])
    assert x['shots'][name+'-top.png'] != x['shots'][name+'-tail.png']
    assert a['results'][name]['pages'] == pages and a['results'][name]['servedMain'] == x['mains'][0]
    results.append(items)
assert results[0] == results[1] and web('old-ui') == web('new-ui')
for suffix in ('top.png','tail.png'):
    assert raw('web02/old-'+suffix) == raw('web02/new-'+suffix)
print(f'OK {len(files)} hashes. Same player, both 1.0.0. Full UTF-8 legacy 26355 > {limit}, pages 20415/6316.')
print('100 ordered items, client caches, 100 rows, 100 forge nodes, 604 labels and both screenshot pairs matched.')
