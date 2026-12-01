'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TmOne, stateFromHook, originOf } = require('../src/state');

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

test('origin: kept from the event that carries it, empty when unknown', () => {
  const t = new TmOne();
  t.hook(ev('UserPromptSubmit', 'old'));
  assert.equal(t.display().sessions[0].origin, '', 'a session the hub did not see start');
  t.hook(ev('SessionStart', 'v', { entrypoint: 'claude-desktop' }));
  t.hook(ev('Notification', 'v', { notification_type: 'idle_prompt' }));
  t.hook(ev('Stop', 'v'));
  const v = t.display().sessions.find((s) => s.key === 'claude:v');
  assert.equal(v.origin, 'app');
  assert.equal(v.state, 'done');
  t.hook(ev('SessionStart', 'n', { entrypoint: 42 }));
  assert.equal(t.display().sessions.find((s) => s.key === 'claude:n').origin, '', 'only a string');
});

test('origin: only the desktop apps are marked, Claude and Codex', () => {
  for (const e of ['claude-desktop', 'claude-desktop-3p', 'local-agent', 'Codex']) assert.equal(originOf(e), 'app', e);
  for (const e of ['cli', 'claude-vscode', 'codex_vscode', 'codex_cli_rs', 'sdk-ts', '', undefined, 42]) assert.equal(originOf(e), '', String(e));
});
