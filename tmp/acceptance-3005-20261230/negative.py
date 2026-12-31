# Exercise the production gate on one mutation at a time. Never edit a production input.
import hashlib, json, os, subprocess as sp, sys
from pathlib import Path as P

out = P(sys.argv[1])
out.mkdir()
bash = 'C:/Program Files/Git/bin/bash.exe' if os.name == 'nt' else 'bash'
gate = 'scripts/check-track-coverage.sh'
src = P('client/assets/scripts')
files = [src/name for name in ('game/session/AppRoot.ts','game/track/TrackEvents.ts',
                                'scene/SocialPanelView.ts','scene/GameBootstrap.ts')]
track = 'this.track(cancel ? TRACK_EVENTS.rallyCancel : TRACK_EVENTS.rallyQuit, { rallyId })'
request = 'const request = cancel ? this.api.rallyCancel({ rallyId }) : this.api.rallyQuit({ rallyId, troops: [], heroes: null })'
missing = '显式按钮没有事件定义'
cases = [
    ('detached',0,"return this.leaveRally(rallyId, 'quit')","return\n    this.leaveRally(rallyId, 'quit')",'quitRally'),
    ('row',2,'this.onRallyQuit?.(id)','this.onRallyCancel?.(id)','quitRally 必须接到'),
    ('binding',3,'this.root?.cancelRally(rallyId)','this.root?.quitRally(rallyId)','cancelRally 必须接到'),
    ('dispatch',0,"await this.write('rallies', request, ['rallies'], data => {","await this.write('rallies', null, ['rallies'], data => {",'leaveRally'),
    ('quit-deleted',0,"return this.leaveRally(rallyId, 'quit')",'return Promise.resolve()','quitRally'),
    ('cancel-deleted',0,"return this.leaveRally(rallyId, 'cancel')",'return Promise.resolve()','cancelRally'),
    ('quit-wrong',0,"leaveRally(rallyId, 'quit')","leaveRally(rallyId, 'cancel')",'quitRally'),
    ('cancel-wrong',0,"leaveRally(rallyId, 'cancel')","leaveRally(rallyId, 'quit')",'cancelRally'),
    ('wrong-id',0,"leaveRally(rallyId, 'quit')","leaveRally('other', 'quit')",'quitRally'),
    ('call-comment',0,track,'// '+track,'leaveRally'),
    ('dead-call',0,track,'if (false) '+track,'leaveRally'),
    ('duplicate',0,track,track+'\n      '+track,'leaveRally'),
    ('condition',0,"const cancel = action === 'cancel'","const cancel = action !== 'cancel'",'leaveRally'),
    ('reversed',0,track,track.replace('rallyCancel : TRACK_EVENTS.rallyQuit','rallyQuit : TRACK_EVENTS.rallyCancel'),'leaveRally'),
    ('quit-lost',0,track,track.replace('rallyQuit','rallyCancel'),'leaveRally'),
    ('cancel-lost',0,track,track.replace('rallyCancel','rallyQuit'),'leaveRally'),
    ('params',0,track,track.replace('{ rallyId }','{ rallyId: action }'),'leaveRally'),
    ('wrong-api',0,request,request.replace('api.rallyCancel','api.rallyQuit'),'leaveRally'),
    ('late',0,track+'\n      '+request,request+'\n      '+track,'leaveRally'),
    ('dictionary',1,"rallyQuit: 'rally_quit'","rallyQuit: 'rally_cancel'",'quitRally'),
    ('panel-button',2,'  override onDisable()', '  cancelButton() { this.onCancelConfirmation?.() }\n  override onDisable()',missing),
    ('direct-button',3,'social.onCancelConfirmation =', "button.on('click', () => this.root?.cancelSocialConfirmation())\n      social.onCancelConfirmation =",missing),
    ('cleanup-event',0,'cancelSocialConfirmation(): void {','cancelSocialConfirmation(): void { this.track(TRACK_EVENTS.socialLeave, {})', missing),
    ('same-prefix',0,'  tickDisbandProtection():','  tickDisbandProtectionButton(): void {}\n  tickDisbandProtection():','没有埋点：tickDisbandProtectionButton'),
    ('missing-draw',0,'this.track(TRACK_EVENTS.gachaDraw, {','this.noTrack(TRACK_EVENTS.gachaDraw, {','没有埋点：drawGacha'),
]
results = {}
for name,i,old,new,reason in [('current',0,'','','96 个面板动作全部有事件'),*cases]:
    args = list(files)
    if old:
        text = files[i].read_text(encoding='utf8')
        assert text.count(old) == 1, (name,text.count(old))
        f = out/(name+'.ts')
        f.write_bytes(text.replace(old,new).encode())
        args[i] = f
    r = sp.run([bash,gate,*[p.as_posix() for p in args]],stdout=sp.PIPE,stderr=sp.STDOUT)
    (out/(name+'.log')).write_bytes(r.stdout)
    log = r.stdout.decode()
    results[name] = dict(exit=r.returncode,expected=reason,sha256=hashlib.sha256(r.stdout).hexdigest(),
                         passed=r.returncode==int(bool(old)) and reason in log)
    if not results[name]['passed']: print(name,r.returncode,log[-180:])
(out/'results.json').write_bytes((json.dumps(results,ensure_ascii=False,indent=2)+'\n').encode())
assert all(a['passed'] for a in results.values())
print('PASS',len(cases),'negative controls and production gate')
