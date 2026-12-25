"""只读复核 #2846 的国战、武将补验回执。参数为本地归档根目录，不启动服务。"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import runpy
import sys


REPO = Path(__file__).resolve().parents[1]
CONFIG = REPO / 'contract/config'
HEAD = 'd2a04e175650e1acbc23db80aa4fcea20525a999'
CAPTURES = {
    'war': ('resume-01a2ad8b/war/war-d2a04e17-01',
            'dc0ba8ff46bd286f9932d97b64096040327c506329099d954a11d96cca6a8c08'),
    'heroes': ('stage-supplement-01a2aa2d/heroes-d2a04e17-01',
               '4689718d64694d2bd57bde2051be132b63e0780a46cad94c4d6d4d6da7933083'),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def manifest(folder):
    return {p.relative_to(folder).as_posix(): sha(p) for p in folder.rglob('*') if p.is_file()}


def unique_match(rows, prefix, pattern):
    matching = [line for line in rows if line.startswith(prefix)]
    require(len(matching) == 1, '缺失或重复 ' + prefix)
    match = re.fullmatch(pattern, matching[0])
    require(match, '格式错误 ' + prefix)
    return tuple(map(int, match.groups()))


def settlement(rows, applied, credited, threshold):
    before, after, delta, minimum = unique_match(
        rows, '战后全服击杀入账', r'战后全服击杀入账（(\d+) → (\d+)，增量 (\d+) ≥ (\d+)）')
    require(after - before == delta == sum(applied) and delta >= threshold == minimum, '击杀与入账不符')
    require(rows.count('WAR榜可读（0）') == 1, '榜单不可读')
    rank, score = unique_match(rows, '攻方已进WAR榜', r'攻方已进WAR榜（myRank=(\d+)，myValue=(\d+)）')
    require(1 <= rank <= credited and score >= threshold, '排名或积分异常')
    return dict(before=before, after=after, delta=delta, minimum=minimum, rank=rank, score=score)


def war_evidence(root, config):
    lines = (root / 'probe.log').read_text('utf-8').splitlines()

    def values(key):
        return [json.loads(line.split(' ', 1)[1]) for line in lines if line.startswith(key + ' ')]

    configs, = values('WAR_REAL_CONFIG_INPUTS')
    require(len(configs) == 48 and {item['file']: item['sha256'] for item in configs} == config, 'war config mismatch')
    roster, = values('GATE_ROSTER_READY')
    army, = values('GATE_ARMY_READY')
    orders = values('REAL_TRAIN_QUEUED')
    joins, captures = values('GATE_RALLY_JOINED'), values('GATE_CAPTURED')
    require(roster['members'] == army['members'] == 50 and roster['allianceSizes'] == [30, 20]
            and len({item['playerId'] for item in orders}) == 50 and all(item['count'] > 0 for item in orders), 'war roster')
    require(roster['captainTroops'] + 49 * roster['memberTroops'] == army['total'] == 175895, 'rally troop count')
    require(len(captures) == len(joins) == len({x['rallyId'] for x in captures}) == len({x['marchId'] for x in captures}) == 4,
            'rally identities')
    gates = {r['id'] for r in read(CONFIG / 'world_target.json')['rows'] if r['id'].startswith('gate_')}
    require({r['gateId'] for r in captures} == gates, 'war gate ids differ')
    for index, (join, result) in enumerate(zip(joins, captures), 1):
        require(join['gate'] == result['gateId'] and join['rallyId'] == result['rallyId'] and result['gatesHeld'] == index
                and join['members'] == 50 and join['troops'] == army['total'] and result['status'] == 'STATIONED',
                'rally result')
    passed = [line[8:] for line in lines if line.startswith('  PASS  ')]
    require(len(passed) == 48 and lines[-1].endswith('48 通过 / 0 失败 / 0 未验证 ===')
            and not any(line.strip().startswith('FAIL') for line in lines), 'war result count')
    for label in ['原始战事已实际进入SIEGE且未作废', '原战事phase=SETTLED，非筹备作废', '战报列表可读',
                  '疲劳 100/100 时第 21 次发起被拒（code=13026', '不存在的路径回 404（404）']:
        require(any(label in line for line in passed), 'war label missing ' + label)
    require([line.strip() for line in lines if '（到顶相）第 ' in line] ==
            [f'（到顶相）第 {i+1} 次：code=0 疲劳(发前)={i*5}' for i in range(20)], 'war fatigue sequence')

    # 击杀数取决于战斗结果。将探针增量和同场两名归属人的实际进账逐项对上。
    threshold, = [r['value'] for r in read(CONFIG / 'global.json')['rows'] if r['id'] == 'WAR_SEASON_POINT_MIN_KILLS']
    siege, = values('REAL_SIEGE_ENTERED')
    require(siege['gatesHeld'] == 4, 'siege gates')
    server = (root / 'backend.log').read_text('utf-8').splitlines()
    key = f"战事主键=war_{siege['warStartedAt']} "
    settled, = [line for line in server if key in line and '榜=WAR' in line]
    credited, = re.findall(r'进账人数=(\d+)', settled)
    records = [re.search(r'\[([0-9a-f]+)\].*国战击杀归属 ownerId=(\S+) 结果=APPLIED 击杀数=(\d+)$', line)
               for line in server if '国战击杀归属' in line]
    require(len(records) == 2 and all(records) and len({r[1] for r in records}) == 1
            and len({r[2] for r in records}) == 2, 'kill ownership')
    applied = [int(r[3]) for r in records]
    totals = settlement(passed, applied, int(credited), threshold)
    return dict(passed=len(passed), troops=army['total'], players=army['members'], gates=len(gates),
                applied=applied, credited=int(credited), reportList=True, playbackVerified=False, **totals)


def hero_evidence(archive, root, bound, runner):
    # 复用两份已冻结的校验器。先校验源码和依赖，再调用只读函数，避开旧启动入口。
    audit = archive / 'resume-01a2aad1/heroes_count/verify.py'
    require(sha(audit) == '2299fc74cd91af2a30714beada803e79df7bc7ab4fbdf96a352b68554af94ff1', 'hero audit SHA')
    hero = runpy.run_path(str(audit))
    owned = hero['OWNED']
    require(sha(owned) == '71a9655762d11f2b92272d9730f256ac2b7e42d2f765425b07a4caaf6519c372', 'hero validator SHA')
    require(sha(owned.with_name('owned_process_job.py')) ==
            '690fcb1b43012dd685210916e2215d37964c3a1189fb895a3f28f2906f5f4fc8', 'job helper SHA')
    require(hero['inputs']() == bound, 'frozen inputs')
    original = archive / 'final-runtime-01'
    require(sha(original / 'run.py') == '6bd206fd18905ec3ec1d7d0589e331da87be17b89b585c12e7b05d6faeaca058'
            and sha(original / 'supplement.py') == '76bc0b3b4a9c09651bfb5f1d0af591a0e33da5d8b4fb7f12daf1726157b6b88c',
            'original wrapper SHA')
    sys.path[:0] = [str(owned.parent), str(original)]
    try:
        validator = runpy.run_path(str(owned))
        released_ms = hero['replay'](bound, runner, validator)
    finally:
        del sys.path[:2]

    def sequence(folder):
        data = read(folder / 'result.actual.json')
        log = (folder / 'probe.log').read_text('utf-8').splitlines()
        summary = json.loads(log.pop())
        hero['check_log'](data['checks'], log)
        require(data['exit'] == 0 and summary == dict(exit=0, passed=len(log), failed=0), 'hero summary')
        counts = hero['polls'](data)
        return hero['sequence'](data, counts), counts, data, log

    # 只扣除第一次解锁成功、第一次训练完成之前的两段轮询，库存快照仍参与有序比较。
    reference, old_polls, _, _ = sequence(hero['OLD'] / 'result')
    checks, polls, data, lines = sequence(root)
    require(checks == reference and len(lines) == len(reference) + polls['unlock'] + polls['train'],
            'hero checks outside polling changed')
    validation = runner['receiptValidation']
    require(len(lines) == validation['allChecks'] and len(data['emittedDispatches']) == 2
            and validation['firstRequestId'] != validation['repeatRequestId']
            and validation['firstMarchId'] != validation['repeatMarchId'], 'hero dispatch identity')
    hero['business'](data, runner, validator)
    rejected = hero['negatives'](data, lines, runner, validator)
    return dict(passed=len(lines), ordered=len(checks), polls=polls, referencePolls=old_polls,
                required=len(runner['requiredChecks']), dispatches=2, releaseMs=released_ms, rejected=rejected)


def verify(archive, case):
    folder, expected = CAPTURES[case]
    capture = archive / folder
    root = capture / 'result'
    require(sha(capture / 'receipt.json') == expected, 'original receipt SHA')
    receipt = read(capture / 'receipt.json')
    bound = read(capture / 'inputs.json')
    runner = read(root / 'runner-result.actual.json')
    owner = read(root / 'owner.actual.json')
    require(receipt['inputs'] == sha(capture / 'inputs.json') and receipt['files'] == manifest(root)
            and receipt['released'] and bound['case'] == case and bound['head'] == receipt['head'] == HEAD
            and bound['main'] == receipt['main'] and receipt['jar'] == bound['jar'], 'capture identity')
    require(sha(REPO / 'tools' / f"verify-{bound['name']}.mjs") == bound['sha256']
            and manifest(CONFIG) == bound['configHashes'], 'probe or config drift')
    require(runner['exit'] == runner['probeExit'] == 0 and not runner['errors'] and not runner['inputDrift'], 'runner')
    require(bound['session'] in (owner.get('sessionId'), owner.get('threadId')) and owner['pid'] > 0
            and owner['storage'] == 'memory' and owner['newUidOnly'] is True and owner['port'] == bound['backend']
            and owner['timeSpeed'] == 100, 'owner mismatch')
    cleanup = runner['cleanup']
    for job in (cleanup['backendJob'], cleanup['probeJob']):
        require(job['allExited'] and job['handleClosed'] and not job['errors'], 'owned job cleanup')
    require(cleanup['backendJob']['childPid'] == owner['pid'], 'backend PID')
    if case == 'heroes':
        require(owner['previewPort'] == bound['preview'] and all(cleanup['portsFree'].values())
                and set(map(int, cleanup['portsFree'])) == {bound['backend'], bound['preview']}, 'launcher cleanup')
        details = hero_evidence(archive, root, bound, runner)
    else:
        require(cleanup['free'] and owner['jarSha256'] == bound['jar'] and owner['configHashes'] == bound['configHashes']
                and runner['head'] == bound['head'] and runner['session'] == bound['session']
                and runner['probeSha256'] == bound['sha256'] and runner['inputs'] == receipt['inputs']
                and runner['listenerSamples'] > 0, 'war ownership')
        details = war_evidence(root, bound['configHashes'])
    return dict(case=case, originalExit=receipt['exit'], originalErrors=receipt['errors'], receipt=expected,
                runnerExit=runner['exit'], probeExit=runner['probeExit'], files=len(receipt['files']),
                screenshots=len(list(root.rglob('*.png'))), details=details)


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('case', choices=CAPTURES)
    args = parser.parse_args()
    result = verify(args.archive.resolve(), args.case)
    print(json.dumps(dict(artifactHead=HEAD, mode='archived-inputs', exit=0, **result), ensure_ascii=False))
