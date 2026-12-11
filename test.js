// Run: node test.js
const assert = require('assert');
const { check, frontmatter } = require('./check.js');

const run = (files, name = 'repo') => check(Object.keys(files), p => Promise.resolve(files[p] ?? null), name);
const tgt = (rep, root, name) => rep.plugins.find(p => p.root === root).targets.find(t => t.name === name);
const has = (t, l, re) => t.items.some(i => i.l === l && re.test(i.m));
const SK = '---\nname: hello\ndescription: Greets\n---\nbody';

(async () => {
  // valid Claude plugin: passes Claude/Codex/Antigravity, fails Gemini with exact reason
  let r = await run({
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'my-plugin', description: 'd' }),
    'skills/hello/SKILL.md': SK,
  }, 'my-plugin');
  assert.equal(tgt(r, '', 'Claude').status, 'pass');
  assert.equal(tgt(r, '', 'ChatGPT / Codex').status, 'pass');
  assert.equal(tgt(r, '', 'Antigravity').status, 'pass');
  assert.equal(tgt(r, '', 'Gemini CLI').status, 'fail');
  assert.ok(has(tgt(r, '', 'Gemini CLI'), 'fail', /missing gemini-extension\.json/));

  // empty description: Claude ok (warn), Codex conversion needs it
  r = await run({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'p' }), 'skills/hello/SKILL.md': SK });
  assert.equal(tgt(r, '', 'Claude').status, 'pass');
  assert.equal(tgt(r, '', 'ChatGPT / Codex').status, 'fail');
  assert.ok(has(tgt(r, '', 'ChatGPT / Codex'), 'fail', /missing or empty "description"/));

  // skill without description fails everywhere skills are read
  r = await run({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'p', description: 'd' }), 'skills/x/SKILL.md': '---\nname: x\n---\n' });
  assert.ok(has(tgt(r, '', 'Antigravity'), 'fail', /skills\/x\/SKILL\.md: missing description/));

  // gemini: name must match dir (warn only)
  r = await run({ 'gemini-extension.json': JSON.stringify({ name: 'other', version: '1.0.0' }), 'GEMINI.md': 'x' }, 'ext');
  assert.equal(tgt(r, '', 'Gemini CLI').status, 'pass');
  assert.ok(has(tgt(r, '', 'Gemini CLI'), 'warn', /should match extension directory "ext"/));

  // monorepo: only nested plugin root reported, marketplace flagged
  r = await run({
    '.claude-plugin/marketplace.json': '{}',
    'plugins/a/.claude-plugin/plugin.json': JSON.stringify({ name: 'a', description: 'd' }),
    'plugins/a/skills/s/SKILL.md': SK,
  });
  assert.deepEqual(r.plugins.map(p => p.root), ['plugins/a']);
  assert.ok(r.marketplace);
  assert.equal(tgt(r, 'plugins/a', 'Claude').status, 'pass');

  // components inside .claude-plugin/ are not found by Claude
  r = await run({ '.claude-plugin/plugin.json': JSON.stringify({ name: 'p', description: 'd' }), '.claude-plugin/skills/s/SKILL.md': SK });
  assert.equal(tgt(r, '', 'Claude').status, 'fail');
  assert.ok(has(tgt(r, '', 'Claude'), 'fail', /no components/));
  assert.ok(has(tgt(r, '', 'Claude'), 'warn', /not inside \.claude-plugin/));

  // invalid JSON
  r = await run({ '.claude-plugin/plugin.json': '{nope', 'skills/s/SKILL.md': SK });
  assert.ok(has(tgt(r, '', 'Claude'), 'fail', /invalid JSON/));

  // lone skill repo: Antigravity only
  r = await run({ 'SKILL.md': SK });
  assert.equal(tgt(r, '', 'Antigravity').status, 'pass');
  assert.equal(tgt(r, '', 'Claude').status, 'fail');

  // frontmatter block scalar description
  assert.equal(frontmatter('---\nname: a\ndescription: >\n  long text\n---').description, 'block');
  assert.equal(frontmatter('no fm'), null);

  console.log('all tests pass');
})().catch(e => { console.error(e); process.exit(1); });
