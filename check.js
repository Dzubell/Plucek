// Pure plugin-structure checker. No DOM, no network: used by index.html and test.js.
// check(paths, read, repoName) -> { marketplace, plugins: [{ root, targets: [{ name, status, items }] }] }
// status: 'pass' (upload directly) | 'fail' (made for this agent, has problems) | 'na' (not made for this agent)
(function (g) {
  const MAX_SKILLS = 50; // shortcut: only first 50 SKILL.md per plugin are read, raise if repos need more
  const POOL = 10; // parallel downloads
  const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  const ok = m => ({ l: 'ok', m }), warn = m => ({ l: 'warn', m }), fail = m => ({ l: 'fail', m }), na = m => ({ l: 'na', m });
  const MARKERS = ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'gemini-extension.json', 'plugin.json'];

  function frontmatter(txt) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(txt || '');
    if (!m) return null;
    const lines = m[1].split(/\r?\n/), out = {};
    lines.forEach((l, i) => {
      const k = /^([\w-]+):\s*(.*)$/.exec(l);
      if (!k) return;
      let v = k[2].trim();
      if (/^[>|][+-]?$/.test(v)) v = /^\s+\S/.test(lines[i + 1] || '') ? 'block' : ''; // YAML block scalar
      out[k[1]] = v.replace(/^["']|["']$/g, '');
    });
    return out;
  }

  async function check(paths, read, repoName, onProgress = () => {}) {
    const set = new Set(paths.filter(p => !p.includes('node_modules/')));
    const cache = new Map();
    const get = p => {
      if (!cache.has(p)) cache.set(p, set.has(p) ? Promise.resolve(read(p)).catch(() => null) : Promise.resolve(null));
      return cache.get(p);
    };
    const j = (r, p) => (r ? r + '/' + p : p);
    const hasDir = (r, d) => [...set].some(p => p.startsWith(j(r, d) + '/'));
    const skills = (r, agents) => [...set].filter(p => {
      const rel = r ? (p.startsWith(r + '/') ? p.slice(r.length + 1) : '') : p;
      return agents ? /^(skills|\.agents\/skills)\/[^/]+\/SKILL\.md$|^SKILL\.md$/.test(rel)
                    : /^skills\/[^/]+\/SKILL\.md$/.test(rel);
    }).sort();

    async function manifest(path, need) {
      const txt = await get(path);
      if (txt == null) return { items: [fail(`${path}: could not read file`)] };
      let data;
      try { data = JSON.parse(txt); } catch (e) { return { items: [fail(`${path}: invalid JSON (${e.message})`)] }; }
      if (!data || typeof data !== 'object') return { items: [fail(`${path}: not a JSON object`)] };
      const items = [ok(`${path} parses`)];
      for (const [f, level] of Object.entries(need))
        if (typeof data[f] !== 'string' || !data[f].trim()) items.push((level === 'fail' ? fail : warn)(`${path}: missing or empty "${f}"`));
      if (typeof data.name === 'string' && data.name && !KEBAB.test(data.name)) items.push(warn(`${path}: name "${data.name}" should be kebab-case`));
      return { items, data };
    }

    async function skillItems(list) {
      const items = [], slice = list.slice(0, MAX_SKILLS);
      let bad = 0;
      for (const p of slice) {
        const fm = frontmatter(await get(p));
        if (!fm) { items.push(fail(`${p}: no YAML frontmatter (needs --- name / description ---)`)); bad++; continue; }
        if (!fm.description) { items.push(fail(`${p}: missing description`)); bad++; }
        if (!fm.name) items.push(warn(`${p}: missing name (folder name is used)`));
        else if (!KEBAB.test(fm.name)) items.push(warn(`${p}: name "${fm.name}" should be lowercase-hyphen`));
      }
      if (slice.length) items.push(ok(`${slice.length - bad}/${slice.length} skills have valid frontmatter`));
      if (list.length > MAX_SKILLS) items.push(warn(`only first ${MAX_SKILLS} of ${list.length} skills checked`));
      return items;
    }

    const claude = async r => {
      const m = j(r, '.claude-plugin/plugin.json');
      const { items } = await manifest(m, { name: 'fail', description: 'warn' });
      const sk = skills(r, false);
      if (!(sk.length || hasDir(r, 'agents') || hasDir(r, 'commands') || set.has(j(r, 'hooks/hooks.json')) || set.has(j(r, '.mcp.json'))))
        items.push(fail('no components: add skills/<name>/SKILL.md, agents/, commands/, hooks/hooks.json or .mcp.json at plugin root'));
      const stray = [...set].filter(p => p.startsWith(j(r, '.claude-plugin/')) && !/(^|\/)\.claude-plugin\/(plugin|marketplace)\.json$/.test(p));
      if (stray.length) items.push(warn(`${stray[0]}: components go at plugin root, not inside .claude-plugin/`));
      return items.concat(await skillItems(sk));
    };

    const codexManifest = r => ['.codex-plugin/plugin.json', 'plugin.json', '.claude-plugin/plugin.json'].map(x => j(r, x)).find(p => set.has(p));
    const codex = async r => {
      const { items } = await manifest(codexManifest(r), { name: 'fail', description: 'fail' });
      const sk = skills(r, false), mcp = set.has(j(r, '.mcp.json'));
      if (!sk.length && !mcp) items.push(fail('no skills/<name>/SKILL.md (skills-only upload needs at least one)'));
      if (mcp) items.push(warn('.mcp.json is not accepted in a skills-only upload; MCP plugins go through the separate "With MCP" submission'));
      return items.concat(await skillItems(sk));
    };

    const gemini = async r => {
      const { items, data } = await manifest(j(r, 'gemini-extension.json'), { name: 'fail', version: 'warn' });
      const dir = r ? r.split('/').pop() : repoName;
      if (data && data.name && dir && data.name !== dir) items.push(warn(`name "${data.name}" should match extension directory "${dir}"`));
      const sk = skills(r, false);
      if (data && !(sk.length || hasDir(r, 'commands') || hasDir(r, 'agents') || set.has(j(r, 'GEMINI.md')) || set.has(j(r, 'hooks/hooks.json')) || data.mcpServers || data.contextFileName))
        items.push(warn('extension provides nothing: add commands/*.toml, GEMINI.md, skills/, agents/, hooks or mcpServers'));
      return items.concat(await skillItems(sk));
    };

    const anti = async r => skillItems(skills(r, true));

    // [name, checker, is this folder packaged for that agent?, what's missing if not]
    const TARGETS = [
      ['Claude', claude, r => set.has(j(r, '.claude-plugin/plugin.json')), '.claude-plugin/plugin.json'],
      ['ChatGPT / Codex', codex, r => !!codexManifest(r), '.codex-plugin/plugin.json (or plugin.json)'],
      ['Gemini CLI', gemini, r => set.has(j(r, 'gemini-extension.json')), 'gemini-extension.json'],
      ['Antigravity', anti, r => skills(r, true).length > 0, 'any SKILL.md'],
    ];

    const roots = new Set();
    for (const p of set) for (const s of MARKERS) if (p === s || p.endsWith('/' + s)) {
      const root = p.slice(0, p.length - s.length).replace(/\/$/, '');
      // a ".xxx-plugin/" dir holds one agent's manifest for its parent; it is never a plugin itself
      if (!root.split('/').pop().startsWith('.')) roots.add(root);
      break;
    }
    if (!roots.size || skills('', true).length) roots.add('');

    // bulk download every SKILL.md the checks will read, POOL at a time; checks below then hit the cache
    const todo = [...new Set([...roots].flatMap(r => [...skills(r, false).slice(0, MAX_SKILLS), ...skills(r, true).slice(0, MAX_SKILLS)]))];
    let done = 0, next = 0;
    onProgress(0, todo.length);
    await Promise.all(Array.from({ length: Math.min(POOL, todo.length) }, async () => {
      while (next < todo.length) { await get(todo[next++]); onProgress(++done, todo.length); }
    }));

    const plugins = await Promise.all([...roots].sort().map(async root => ({
      root,
      targets: await Promise.all(TARGETS.map(async ([name, fn, applies, need]) => {
        if (!applies(root)) return { name, status: 'na', items: [na(`no ${need} in this folder, so ${name} won't recognize it`)] };
        const items = await fn(root);
        return { name, status: items.some(i => i.l === 'fail') ? 'fail' : 'pass', items };
      })),
    })));
    return { marketplace: set.has('.claude-plugin/marketplace.json'), plugins };
  }

  const api = { check, frontmatter };
  if (typeof module !== 'undefined') module.exports = api; else g.PluginCheck = api;
})(this);