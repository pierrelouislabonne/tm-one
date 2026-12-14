'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TmOne, stateFromHook, projectName, appPlaces } = require('../src/state');

const ev = (name, session = 's1', extra = {}) => ({ hook_event_name: name, session_id: session, cwd: '/Users/me/Projects/feedae', ...extra });

test('Claude Code event mapping', () => {
  assert.equal(stateFromHook(ev('UserPromptSubmit')), 'thinking');
  assert.equal(stateFromHook(ev('PreToolUse')), 'thinking');
  assert.equal(stateFromHook(ev('PostToolUse')), 'thinking');
  assert.equal(stateFromHook(ev('PermissionRequest')), 'waiting');
  assert.equal(stateFromHook(ev('Notification', 's1', { notification_type: 'permission_prompt' })), 'waiting');
  assert.equal(stateFromHook(ev('Notification', 's1', { notification_type: 'idle_prompt' })), null);
  assert.equal(stateFromHook(ev('Stop')), 'done');
  assert.equal(stateFromHook(ev('Stop', 's1', { agent_id: 'x' })), null, 'a subagent Stop is ignored');
  assert.equal(stateFromHook(ev('SubagentStop')), null);
  assert.equal(stateFromHook(ev('SessionEnd')), 'end');
  assert.equal(stateFromHook(ev('Interrupt')), 'idle', 'Codex: turn interrupted by the user');
  assert.equal(stateFromHook(ev('StopFailure', 's1', { error: 'rate_limit' })), 'error');
  assert.equal(stateFromHook(ev('StopFailure', 's1', { error: 'max_output_tokens' })), 'waiting', 'a cut reply: "continue" is enough');
  assert.equal(stateFromHook(ev('StopFailure', 's1', { agent_id: 'x', error: 'rate_limit' })), null, 'a subagent\'s');
});

test('a full turn: thinking → waiting → thinking → done', () => {
  const t = new TmOne();
  assert.equal(t.hook(ev('UserPromptSubmit')).global, 'thinking');
  assert.equal(t.hook(ev('PermissionRequest')).global, 'waiting');
  assert.equal(t.hook(ev('PostToolUse')).global, 'thinking', 'after approval, back to thinking');
  assert.equal(t.hook(ev('Stop')).global, 'done');
  assert.equal(t.hook(ev('UserPromptSubmit')).global, 'thinking', 'replying clears "done"');
  assert.equal(t.hook(ev('SessionEnd')).sessions.length, 0);
});

test('multiple agents: waiting › thinking › done', () => {
  const t = new TmOne();
  t.hook(ev('Stop', 'b'));
  assert.equal(t.display().global, 'done');
  t.hook(ev('UserPromptSubmit', 'a'));
  assert.equal(t.display().global, 'thinking', 'an agent at work wins over a finished one');
  t.hook(ev('PermissionRequest', 'c'));
  assert.equal(t.display().global, 'waiting');
  t.hook(ev('Stop', 'c'));
  assert.equal(t.display().global, 'thinking', 'still one at work');
  t.signal({ agent: 'codex', session: 'z', state: 'thinking' });
  assert.equal(t.display().sessions.length, 4);
});

test('bands mode: one band per active agent, at most 4, most urgent kept', () => {
  const t = new TmOne({ mode: 'bands' });
  t.hook(ev('UserPromptSubmit', 'a'));
  t.hook(ev('Stop', 'b'));
  assert.deepEqual(t.display().bands, ['thinking', 'done']);
  for (const s of ['c', 'd', 'e']) t.hook(ev('UserPromptSubmit', s));
  t.hook(ev('PermissionRequest', 'e'));
  assert.deepEqual(t.display().bands, ['thinking', 'thinking', 'thinking', 'waiting'], 'the finished one gives way');
  const empty = new TmOne({ mode: 'bands' });
  assert.deepEqual(empty.display().bands, ['idle']);
});

test('tracking: uncheck an agent or ignore a project', () => {
  const t = new TmOne();
  t.hook(ev('PermissionRequest', 'a'));
  t.hook(ev('UserPromptSubmit', 'b', { cwd: '/Users/me/Projects/personal' }));
  t.setTracking('claude:a', false);
  assert.equal(t.display().global, 'thinking');
  t.setProjectRule('/Users/me/Projects/personal', true);
  assert.equal(t.display().global, 'idle');
  t.setTracking('claude:a', true);
  assert.equal(t.display().global, 'waiting');
});

test('expiry: thinking with no news, done turning off, forgotten session', () => {
  const t = new TmOne();
  const t0 = 1_000_000;
  t.hook(ev('UserPromptSubmit', 'a'), 'claude', t0);
  t.hook(ev('Stop', 'b'), 'claude', t0);
  t.sweep(t0 + 11 * 60e3);
  let s = Object.fromEntries(t.display().sessions.map((x) => [x.key, x.state]));
  assert.equal(s['claude:a'], 'thinking');
  assert.equal(s['claude:b'], 'idle');
  t.sweep(t0 + 21 * 60e3);
  s = Object.fromEntries(t.display().sessions.map((x) => [x.key, x.state]));
  assert.equal(s['claude:a'], 'idle');
  t.sweep(t0 + 82 * 60e3);
  assert.equal(t.display().sessions.length, 0);
});

test('sounds: chime when an agent starts waiting, ding when it finishes', () => {
  const t = new TmOne();
  const sounds = [];
  t.onChange((_, sound) => sounds.push(sound));
  t.hook(ev('UserPromptSubmit'));
  t.hook(ev('PreToolUse'));            // same state: no notification
  t.hook(ev('PermissionRequest'));
  t.hook(ev('PostToolUse'));
  t.hook(ev('Stop'));
  assert.deepEqual(sounds, [null, 'chime', null, 'ding']);
});

test('error: a turn that died on an API error, its type kept, never its message', () => {
  const t = new TmOne();
  t.hook(ev('UserPromptSubmit'));
  const d = t.hook(ev('StopFailure', 's1', { error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }));
  assert.equal(d.global, 'error');
  assert.equal(d.sessions[0].error, 'rate_limit');
  assert.equal(JSON.stringify(d).includes('Rate limit reached'), false, 'the message is content: never kept');
  assert.equal(t.hook(ev('UserPromptSubmit')).sessions[0].error, '', 'the next prompt clears it');
  t.hook(ev('StopFailure', 's1', { error: 'billing_error' }));
  assert.equal(t.hook(ev('SessionStart')).global, 'idle', 'so does a new start');
  t.hook(ev('UserPromptSubmit', 'n'));
  assert.equal(t.hook(ev('StopFailure', 'n', { error: 'brand_new_type' })).sessions[0].error, 'unknown', 'a type Claude Code adds later');
  assert.equal(t.signal({ agent: 'cursor', session: 'c', state: 'error' }).sessions.find((x) => x.key === 'cursor:c').error, '', 'a generic signal says no type');
});

test('error: only a turn under way can die, whatever StopFailure says (claude-code#91419)', () => {
  const t = new TmOne();
  assert.equal(t.hook(ev('StopFailure', 'new', { error: 'server_error' })), null, 'a session never seen working');
  t.hook(ev('UserPromptSubmit', 'a'));
  t.hook(ev('Stop', 'a'));
  assert.equal(t.hook(ev('StopFailure', 'a', { error: 'server_error' })), null, 'done');
  t.hook(ev('PermissionRequest', 'b'));
  assert.equal(t.hook(ev('StopFailure', 'b', { error: 'server_error' })), null, 'waiting');
  t.hook(ev('SessionStart', 'c'));
  assert.equal(t.hook(ev('StopFailure', 'c', { error: 'server_error' })), null, 'idle');
  t.hook(ev('UserPromptSubmit', 'd'));
  assert.equal(t.hook(ev('StopFailure', 'd', { agent_id: 'sub', error: 'server_error' })), null, 'a subagent\'s');
  assert.deepEqual(t.display().sessions.map((s) => s.state), ['waiting', 'thinking', 'done', 'idle', 'idle']);
});

test('error: wins over waiting, in both modes, rings the chime, and goes idle after 30 min', () => {
  const t = new TmOne({ mode: 'bands' });
  const sounds = [];
  t.onChange((_, sound) => sounds.push(sound));
  const t0 = 1_000_000;
  t.hook(ev('PermissionRequest', 'a'), 'claude', t0);
  t.hook(ev('UserPromptSubmit', 'b'), 'claude', t0);
  t.hook(ev('StopFailure', 'b', { error: 'server_error' }), 'claude', t0);
  assert.deepEqual(sounds, ['chime', null, 'chime']);
  assert.equal(t.display(t0).global, 'error');
  assert.deepEqual(t.display(t0).bands, ['waiting', 'error'], 'in order of arrival');
  t.setMode('priority', t0);
  assert.deepEqual(t.display(t0).bands, ['error']);
  t.sweep(t0 + 29 * 60e3);
  assert.equal(t.display(t0).global, 'error');
  t.sweep(t0 + 31 * 60e3);
  assert.equal(t.display().sessions.find((s) => s.key === 'claude:b').state, 'idle');
});

test('whereabouts: the tty and app from SessionStart, kept for the later events; anything else is dropped', () => {
  const t = new TmOne();
  t.hook(ev('SessionStart', 'w', { tty: '/dev/ttys003', app: 'com.apple.Terminal' }));
  t.hook(ev('UserPromptSubmit', 'w'));
  const w = t.display().sessions.find((s) => s.key === 'claude:w');
  assert.deepEqual([w.tty, w.app], ['/dev/ttys003', 'com.apple.Terminal']);
  t.hook(ev('SessionStart', 'x', { tty: '/dev/ttys1; rm -rf ~', app: 'a" & do shell script "x' }));
  const x = t.display().sessions.find((s) => s.key === 'claude:x');
  assert.deepEqual([x.tty, x.app], ['', '']);
});

test('sessions: most urgent first, then in order of arrival', () => {
  const t = new TmOne();
  t.hook(ev('Stop', 'a'));
  t.hook(ev('UserPromptSubmit', 'b'));
  t.hook(ev('SessionStart', 'c'));
  t.hook(ev('UserPromptSubmit', 'd'));
  t.hook(ev('PermissionRequest', 'e'));
  assert.deepEqual(t.display().sessions.map((s) => s.key), ['claude:e', 'claude:b', 'claude:d', 'claude:a', 'claude:c']);
});

test('transitions: each change of state once, for the log', () => {
  const seen = [];
  const t = new TmOne({ onTransition: ({ from, to, source }) => seen.push(`${from}→${to} (${source})`) });
  t.hook(ev('UserPromptSubmit'));
  t.hook(ev('PreToolUse'));                                  // still thinking
  t.hook(ev('Notification', 's1', { notification_type: 'idle_prompt' }));  // no state
  t.hook(ev('Stop'));
  t.hook(ev('SessionEnd'));
  t.hook(ev('SessionEnd'));                                  // already gone
  assert.deepEqual(seen, ['null→thinking (UserPromptSubmit)', 'thinking→done (Stop)', 'done→end (SessionEnd)']);
});

test('project: the folder\'s name, none in a folder an app made for itself', () => {
  const mac = appPlaces({ home: '/Users/me', tmp: '/var/folders/ab/xyz/T', env: {} });
  for (const cwd of [
    '/Users/me/Library/Application Support/Claude/scratch-workspaces/2ac9/90b6/scratch-2026-12-02-d9f99d',
    '/Users/me/Library/Application Support/Claude/local-agent-mode-sessions/2ac9/90b6',
    '/Users/me/Documents/Codex/2026-12-02/te',
    '/Users/me/Documents/Codex/2026-12-02/que-penses-tu-de-mon-devis/outputs',
    '/var/folders/ab/xyz/T/run', '/private/var/folders/ab/xyz/T/run', '/tmp/demo', '/private/tmp/demo',
  ]) assert.equal(projectName(cwd, mac), '', cwd);
  for (const [cwd, name] of [
    ['/Users/me/Projects/tm-one', 'tm-one'], ['/Users/me/Projects/tm-one/', 'tm-one'],
    ['/Users/me/Documents/Codex', 'Codex'], ['/Users/me/Documents/Codex/my-plugin', 'my-plugin'],
    ['/Users/me/Library-notes', 'Library-notes'], ['/tmpfiles/x', 'x'],
  ]) assert.equal(projectName(cwd, mac), name, cwd);
  assert.equal(projectName('', mac), '');

  const win = appPlaces({ home: 'C:\\Users\\me', tmp: 'C:\\Users\\me\\AppData\\Local\\Temp', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' } });
  assert.equal(projectName('C:\\Users\\me\\AppData\\Roaming\\Claude\\scratch-workspaces\\a\\b', win), '');
  assert.equal(projectName('c:\\users\\me\\documents\\codex\\2026-12-02\\te', win), '');
  assert.equal(projectName('C:\\Users\\me\\code\\tm-one', win), 'tm-one');

  const t = new TmOne({ places: mac });
  t.hook(ev('UserPromptSubmit', 'scratch', { cwd: '/Users/me/Documents/Codex/2026-12-02/te' }));
  t.hook(ev('UserPromptSubmit', 'real', { cwd: '/Users/me/Projects/tm-one' }));
  const [scratch, real] = t.display().sessions;
  assert.equal(scratch.project, '');
  assert.equal(scratch.cwd, '/Users/me/Documents/Codex/2026-12-02/te', 'the folder is still known');
  assert.equal(real.project, 'tm-one');
});

test('cubes: a session lights a cube only once put on it, each cube in its own mode', () => {
  const t = new TmOne();
  t.setCubes(['desk', 'studio']);
  t.hook(ev('PermissionRequest', 'a'));
  t.hook(ev('UserPromptSubmit', 'b'));
  t.hook(ev('Stop', 'c'));
  let d = t.display();
  assert.equal(d.global, 'waiting', 'global stays every followed session, cube or not');
  assert.deepEqual(d.cubes, [
    { id: 'desk', mode: 'priority', magnet: false, global: 'idle', bands: ['idle'] },
    { id: 'studio', mode: 'priority', magnet: false, global: 'idle', bands: ['idle'] },
  ], 'nothing on a cube until put there');
  assert.ok(d.sessions.every((s) => s.cube === ''));

  t.assign('claude:a', 'desk');
  t.assign('claude:b', 'desk');
  t.assign('claude:c', 'studio');
  d = t.display();
  assert.deepEqual(d.cubes.map((c) => c.global), ['waiting', 'done']);
  assert.equal(d.sessions.find((s) => s.key === 'claude:b').cube, 'desk');

  t.setCubeMode('desk', 'bands');
  assert.deepEqual(t.display().cubes[0], { id: 'desk', mode: 'bands', magnet: false, global: 'waiting', bands: ['waiting', 'thinking'] });
  assert.equal(t.display().mode, 'priority', 'the global mode is left alone');

  assert.equal(t.assign('claude:a', 'kitchen'), null, 'a cube the app doesn\'t know');
  assert.equal(t.assign('claude:nope', 'desk'), null, 'a session that isn\'t there');
  assert.equal(t.setCubeMode('desk', 'nope'), null);
  t.assign('claude:a', null);
  assert.deepEqual(t.display().cubes[0].bands, ['thinking'], 'taken off its cube');
});

test('cubes: a session that ends, an ignored project or a forgotten cube leaves its cube', () => {
  const t = new TmOne();
  t.setCubes(['desk', 'studio']);
  t.hook(ev('UserPromptSubmit', 'a'));
  t.hook(ev('UserPromptSubmit', 'b', { cwd: '/Users/me/Projects/personal' }));
  t.hook(ev('UserPromptSubmit', 'c'));
  t.assign('claude:a', 'desk');
  t.assign('claude:b', 'desk');
  t.assign('claude:c', 'studio');
  t.setProjectRule('/Users/me/Projects/personal', true);
  assert.equal(t.display().sessions.find((s) => s.key === 'claude:b').cube, '');
  t.hook(ev('SessionEnd', 'a'));
  assert.equal(t.display().cubes[0].global, 'idle');
  t.hook(ev('UserPromptSubmit', 'a'));
  assert.equal(t.display().sessions.find((s) => s.key === 'claude:a').cube, '', 'a new session with the same id starts on no cube');

  t.setCubes(['desk']);
  assert.deepEqual(t.display().cubes.map((c) => c.id), ['desk']);
  assert.equal(t.display().sessions.find((s) => s.key === 'claude:c').cube, '', 'its cube forgotten');
  assert.equal(t.setCubes('desk'), null);
  t.setCubes(['desk', 'Not An Id', 'desk']);
  assert.deepEqual(t.display().cubes.map((c) => c.id), ['desk'], 'odd or repeated ids are left out');
});

test('cubes: a session from an ignored project, put on a cube, is followed again', () => {
  const t = new TmOne({ rules: { ignore: ['/Users/me/Projects'] } });
  t.setCubes(['desk']);
  t.hook(ev('PermissionRequest', 'a'));
  assert.equal(t.display().sessions[0].tracked, false);
  t.assign('claude:a', 'desk');
  assert.equal(t.display().sessions[0].tracked, true);
  assert.equal(t.display().cubes[0].global, 'waiting');
});

test('cubes: each cube rings for the sessions on it', () => {
  const t = new TmOne();
  const heard = [];
  t.onChange((_, sound, sounds) => heard.push([sound, sounds]));
  t.setCubes(['desk', 'studio']);
  t.hook(ev('UserPromptSubmit', 'a'));
  t.hook(ev('UserPromptSubmit', 'b'));
  t.assign('claude:a', 'desk');
  t.assign('claude:b', 'studio');
  heard.length = 0;
  t.hook(ev('PermissionRequest', 'a'));
  t.hook(ev('Stop', 'b'));
  t.hook(ev('UserPromptSubmit', 'c'));
  t.hook(ev('Stop', 'c'));
  assert.deepEqual(heard, [
    ['chime', { desk: 'chime' }],
    ['ding', { studio: 'ding' }],
    [null, {}],
    ['ding', {}],
  ]);
  heard.length = 0;
  t.assign('claude:c', 'desk');
  assert.deepEqual(heard, [[null, {}]], 'putting a done session on a cube doesn\'t ring');
});

test('cubes: a magnet puts every new session on its cube, one cube at a time', () => {
  const t = new TmOne();
  t.setCubes(['desk', 'studio']);
  t.hook(ev('UserPromptSubmit', 'old'));
  t.setCubeMagnet('desk', true);
  t.setCubeMagnet('studio', true);
  t.hook(ev('UserPromptSubmit', 'new'));
  const cube = (k) => t.display().sessions.find((s) => s.key === k).cube;
  assert.equal(cube('claude:old'), '', 'sessions already there stay put');
  assert.equal(cube('claude:new'), 'studio', 'the last magnet on wins');
  assert.deepEqual(t.display().cubes.map((c) => c.magnet), [false, true]);
  assert.equal(new TmOne(JSON.parse(JSON.stringify(t.exportSettings()))).display().cubes[1].magnet, true, 'kept with the settings');
});

test('cubes: their modes are saved with the settings, and read back', () => {
  const t = new TmOne();
  t.setCubes(['desk', 'studio']);
  t.setCubeMode('studio', 'bands');
  const saved = t.exportSettings();
  assert.deepEqual(saved.cubes, { desk: { mode: 'priority', magnet: false }, studio: { mode: 'bands', magnet: false } });
  const again = new TmOne(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(again.display().cubes.map((c) => [c.id, c.mode]), [['desk', 'priority'], ['studio', 'bands']]);
  assert.deepEqual(new TmOne({ cubes: { 'Bad Id': {}, ok: null } }).display().cubes, [{ id: 'ok', mode: 'priority', magnet: false, global: 'idle', bands: ['idle'] }]);
});
