// Takes README screenshots of Jira Tabs and GitLab Tabs (run from source) against a demo site
// served here, so no real company data appears. The demo pages are plain, generic pages, not
// copies of Jira's or GitLab's own design.
// Usage (from the desktop folder): node test/screenshots.mjs [output folder]
// The output folder defaults to ../docs/screenshots, the images the READMEs show.
import https from 'node:https';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCert } from './cert.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const outDir = path.resolve(process.argv[2] || path.join(appDir, '..', 'docs', 'screenshots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'jira-tabs-shots-'));
const cert = makeCert(work);
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(outDir, { recursive: true });

// ---------- demo site ----------

const icon = (bg, letter) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${bg}"/><text x="16" y="22" font-family="Helvetica,Arial" font-size="17" font-weight="700" fill="#fff" text-anchor="middle">${letter}</text></svg>`)}`;
const CSS = `
*{box-sizing:border-box} body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1f2933;background:#fff;display:flex;min-height:100vh}
nav{width:220px;background:#f4f5f7;border-right:1px solid #e3e6ea;padding:18px 12px;flex:none}
nav b{display:block;font-size:12px;color:#6b7785;text-transform:uppercase;letter-spacing:.04em;margin:14px 8px 6px}
nav a{display:block;padding:6px 8px;border-radius:6px;color:#1f2933;text-decoration:none} nav a.on{background:#dfe6f3;color:#1d4ed8;font-weight:600}
main{flex:1;padding:22px 34px;max-width:980px} .crumbs{color:#6b7785;font-size:13px} .crumbs a{color:#6b7785}
h1{font-size:24px;margin:6px 0 14px;font-weight:600} h2{font-size:15px;margin:22px 0 8px}
.row{display:flex;gap:28px} .body{flex:1} aside{width:240px;flex:none;font-size:13px}
aside dt{color:#6b7785;margin-top:10px} aside dd{margin:2px 0 0}
.pill{display:inline-block;padding:2px 9px;border-radius:5px;font-size:12px;font-weight:600;background:#dbeafe;color:#1e40af}
.pill.done{background:#dcfce7;color:#166534} .pill.todo{background:#eceef1;color:#374151} .pill.open{background:#dcfce7;color:#166534}
a{color:#1d4ed8} .comment{border-top:1px solid #e3e6ea;padding:10px 0} .who{font-weight:600}
.avatar{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:#c7d2fe;color:#3730a3;font-size:11px;font-weight:700;margin-right:6px;vertical-align:middle}
table{border-collapse:collapse;width:100%} td{padding:9px 6px;border-top:1px solid #e3e6ea} td.k{width:90px;color:#6b7785}
.tabsbar{display:flex;gap:18px;border-bottom:1px solid #e3e6ea;margin:4px 0 14px} .tabsbar span{padding:6px 0} .tabsbar span.on{border-bottom:2px solid #c2410c;font-weight:600}
code{background:#f4f5f7;padding:1px 5px;border-radius:4px}`;
const page = (title, favicon, navHtml, mainHtml) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<link rel="icon" href="${favicon}"><style>${CSS}</style></head><body><nav>${navHtml}</nav><main>${mainHtml}</main></body></html>`;

const JIRA_ICON = icon('#2563eb', 'J');
const WIKI_ICON = icon('#7c3aed', 'W');
const GIT_ICON = icon('#c2410c', 'G');
const jiraNav = (on) => `<b>Demo project</b><a class="${on === 'foryou' ? 'on' : ''}" href="/jira/for-you">For you</a>
<a href="/jira/software/projects/DEMO/boards/1">Board</a><a class="${on === 'issue' ? 'on' : ''}" href="/browse/DEMO-12">Issues</a>
<b>Spaces</b><a href="/wiki/spaces/ENG/pages/2001/Release+checklist">Engineering</a>`;
const ISSUES = {
  'DEMO-12': ['Checkout times out on slow networks', 'In progress', '', 'Sam Lee', 'High'],
  'DEMO-7': ['Add order history export to CSV', 'To do', 'todo', 'Ana Ruiz', 'Medium'],
  'DEMO-15': ['Show delivery estimate on the basket page', 'In review', '', 'Sam Lee', 'Medium'],
  'DEMO-3': ['Upgrade payment library to version 5', 'Done', 'done', 'Kim Park', 'Low'],
  'DEMO-21': ['Retry failed webhook deliveries', 'To do', 'todo', 'Ana Ruiz', 'High'],
};
const issuePage = (key) => {
  const [title, status, cls, who, prio] = ISSUES[key];
  return page(`[${key}] ${title} - Jira`, JIRA_ICON, jiraNav('issue'), `
<div class="crumbs"><a href="/jira/software/projects/DEMO/boards/1">Demo project</a> / ${key}</div>
<h1>${title}</h1><div class="row"><div class="body">
<h2>Description</h2><p>On connections slower than 1 Mbit/s the payment step waits for the address lookup, then gives up after 10 seconds.
Customers see “Something went wrong” and have to start again.</p>
<p>Related: <a href="/browse/DEMO-7">DEMO-7</a>, <a href="/browse/DEMO-15">DEMO-15</a> ·
Notes: <a href="/wiki/spaces/ENG/pages/2001/Release+checklist">Release checklist</a></p>
<h2>Comments</h2>
<div class="comment"><span class="avatar">AR</span><span class="who">Ana Ruiz</span><p>Reproduced with network throttling set to “Slow 3G”. The lookup call is the slow part.</p></div>
<div class="comment"><span class="avatar">SL</span><span class="who">Sam Lee</span><p>Moving the lookup after the payment form fixes it; the change is in <a href="https://gitlab.com/example-group/shop/-/merge_requests/42">!42</a>.</p></div>
</div><aside><dl><dt>Status</dt><dd><span class="pill ${cls}">${status}</span></dd><dt>Assignee</dt><dd>${who}</dd><dt>Priority</dt><dd>${prio}</dd>
<dt>Sprint</dt><dd>Sprint 14</dd><dt>Updated</dt><dd>2 hours ago</dd></dl></aside></div>`);
};
const forYou = () => page('For you - Jira', JIRA_ICON, jiraNav('foryou'), `<h1>For you</h1><h2>Assigned to me</h2><table>
${Object.entries(ISSUES).map(([k, [t, s, c]]) => `<tr><td class="k"><a href="/browse/${k}">${k}</a></td><td><a href="/browse/${k}">${t}</a></td><td><span class="pill ${c}">${s}</span></td></tr>`).join('')}</table>`);
const wikiPage = () => page('Release checklist - Engineering - Confluence', WIKI_ICON,
  '<b>Engineering</b><a class="on" href="/wiki/spaces/ENG/pages/2001/Release+checklist">Release checklist</a><a href="/wiki/spaces/ENG/pages/2002/On-call+guide">On-call guide</a>', `
<div class="crumbs">Engineering / Pages</div><h1>Release checklist</h1>
<ol><li>All issues in the sprint are <span class="pill done">Done</span> or moved.</li><li>Merge requests are approved and the pipeline is green.</li>
<li>Release notes are written in <a href="/browse/DEMO-12">DEMO-12</a> and the linked issues.</li><li>Announce the release in the team channel.</li></ol>`);

const gitNav = (on) => `<b>example-group / shop</b><a href="/example-group/shop/-/issues">Issues</a>
<a class="${on === 'mr' ? 'on' : ''}" href="/example-group/shop/-/merge_requests">Merge requests</a><a href="/example-group/shop/-/pipelines">Pipelines</a>`;
const MRS = { 42: 'Fix checkout timeout on slow networks', 40: 'Add CSV export for order history' };
const mrPage = (n) => page(`${MRS[n]} (!${n}) · Merge requests · example-group / shop · GitLab`, GIT_ICON, gitNav('mr'), `
<div class="crumbs">example-group / shop / Merge requests / !${n}</div><h1>${MRS[n]}</h1>
<p><span class="pill open">Open</span> &nbsp;Sam Lee wants to merge <code>fix-checkout-timeout</code> into <code>main</code></p>
<div class="tabsbar"><span class="on">Overview</span><span>Commits 3</span><span>Pipelines 2</span><span>Changes 4</span></div>
<p>Moves the address lookup after the payment form, so a slow lookup no longer times out the checkout.</p>
<p>Closes <a href="/example-group/shop/-/issues/17">#17</a>. Part of <a href="/groups/example-group/-/epics/3">&amp;3</a>.</p>
<h2>Pipeline</h2><p><span class="pill done">Passed</span> &nbsp;12 jobs in 6 minutes</p>`);
const gitIssue = () => page('Checkout times out on slow networks (#17) · Issues · example-group / shop · GitLab', GIT_ICON, gitNav('issue'), `
<div class="crumbs">example-group / shop / Issues / #17</div><h1>Checkout times out on slow networks</h1><p><span class="pill open">Open</span></p>
<p>Fixed by <a href="/example-group/shop/-/merge_requests/42">!42</a>.</p>`);
const gitEpic = () => page('Faster checkout (&3) · Epics · example-group · GitLab', GIT_ICON, gitNav(''), '<h1>Faster checkout</h1><p>Epic &amp;3</p>');

https.createServer(cert, (req, res) => {
  const host = (req.headers.host || '').split(':')[0];
  const u = new URL(req.url, `https://${req.headers.host}`);
  const send = (html) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); };
  if (host === 'your-company.atlassian.net') {
    const key = /^\/browse\/(DEMO-\d+)$/.exec(u.pathname)?.[1];
    if (key && ISSUES[key]) return send(issuePage(key));
    if (u.pathname.startsWith('/wiki/')) return send(wikiPage());
    return send(forYou());
  }
  if (host === 'gitlab.com') {
    const mr = /merge_requests\/(\d+)$/.exec(u.pathname)?.[1];
    if (mr && MRS[mr]) return send(mrPage(mr));
    if (/issues\/17$/.test(u.pathname)) return send(gitIssue());
    if (/epics\/3$/.test(u.pathname)) return send(gitEpic());
    return send(mrPage(42));
  }
  res.writeHead(404); res.end();
}).listen(4443, '127.0.0.1');

// ---------- driving the app ----------

let ws, id = 0, appProc;
const pending = new Map();
const sessions = new Map();
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const n = ++id;
  pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id: n, method, params, sessionId }));
});
const targets = async () => (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
const attach = async (targetId) => {
  if (!sessions.has(targetId)) sessions.set(targetId, (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
  return sessions.get(targetId);
};
const evalIn = async (targetId, expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, await attach(targetId));
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const uiTarget = async () => (await targets()).find((t) => t.url.endsWith('/ui/index.html'));
const ui = async (expr) => evalIn((await uiTarget()).targetId, expr);
const action = async (name, arg, wait = 1200) => { await ui(`jiraTabs.action(${JSON.stringify(name)}, ${JSON.stringify(arg ?? null)})`); await sleep(wait); return ui('state'); };
const tabId = (s, re) => s.tabs.find((t) => re.test(t.url)).id;

async function run(profileId, site, hostRule, steps, file) {
  const userData = mkdtempSync(path.join(work, 'shots-user-'));
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    site, pinned: profileId === 'jira' ? [`${site}/jira/for-you`] : [], closeUnusedTabsAfterMinutes: 0, sleepUnusedTabsAfterMinutes: 0, preloadLinks: false, lightIssues: false,
  }));
  writeFileSync(path.join(userData, 'session.json'), JSON.stringify({ tabs: [], bounds: { x: 80, y: 60, width: 1280, height: 760 } }));
  appProc = spawn(path.join(appDir, 'node_modules', '.bin', 'electron'), ['.', `--remote-debugging-port=${PORT}`,
    `--host-resolver-rules=${hostRule}`, '--ignore-certificate-errors'], {
    cwd: appDir, stdio: 'ignore',
    env: { ...process.env, APP_PROFILE: profileId, TABS_USER_DATA: userData, TABS_TEST: '1', TABS_NO_LOCAL_CONFIG: '1' },
  });
  try {
    let ver;
    for (let i = 0; i < 80 && !ver; i++) { await sleep(250); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
    ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    sessions.clear();
    for (let i = 0; i < 60; i++) { if ((await ui('state.tabs.length').catch(() => 0)) > 0) break; await sleep(250); }
    await sleep(1500);
    await steps();
    await sleep(1500);

    // The tab strip and the page are drawn separately; put them together with the window's
    // corners and buttons, on a transparent background with a soft shadow.
    const uiT = await uiTarget();
    const s = await ui('state');
    const pageT = (await targets()).find((t) => t.url === s.url);
    for (const t of [uiT, pageT]) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, await attach(t.targetId));
    await sleep(500);
    const strip = (await send('Page.captureScreenshot', { format: 'png' }, await attach(uiT.targetId))).data;
    const body = (await send('Page.captureScreenshot', { format: 'png' }, await attach(pageT.targetId))).data;
    const png = await evalIn(uiT.targetId, `(async () => {
      const load = (b64) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = 'data:image/png;base64,' + b64; });
      const [a, b] = await Promise.all([load(${JSON.stringify(strip)}), load(${JSON.stringify(body)})]);
      const W = innerWidth, H = innerHeight, TOP = 78, dpr = a.width / W, pad = 36, r = 10;
      const c = document.createElement('canvas'); c.width = (W + pad * 2) * dpr; c.height = (H + pad * 2) * dpr;
      const g = c.getContext('2d'); g.scale(dpr, dpr);
      const shape = () => { g.beginPath(); g.roundRect(pad, pad, W, H, r); };
      g.save(); g.shadowColor = 'rgba(0,0,0,.28)'; g.shadowBlur = 28; g.shadowOffsetY = 10; shape(); g.fillStyle = '#fff'; g.fill(); g.restore();
      g.save(); shape(); g.clip();
      g.drawImage(a, 0, 0, a.width, TOP * dpr, pad, pad, W, TOP);
      g.drawImage(b, 0, 0, b.width, b.height, pad, pad + TOP, W, H - TOP);
      [['#ff5f57', 20], ['#febc2e', 40], ['#28c840', 60]].forEach(([col, x]) => { g.beginPath(); g.arc(pad + x, pad + 18, 6, 0, 7); g.fillStyle = col; g.fill(); });
      g.restore(); g.save(); shape(); g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 1; g.stroke(); g.restore();
      return c.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(outDir, file), Buffer.from(png, 'base64'));
    console.log('wrote', file, s.tabs.map((t) => `${t.pinned ? '*' : ''}${t.title.slice(0, 30)}${t.asleep ? ' (asleep)' : ''}`).join(' | '));
  } finally {
    appProc.kill();
    await sleep(1500);
    ws?.close();
    rmSync(userData, { recursive: true, force: true });
  }
}

const JIRA = 'https://your-company.atlassian.net';
await run('jira', JIRA, 'MAP your-company.atlassian.net 127.0.0.1:4443', async () => {
  await action('go', 'DEMO-12');
  for (const key of ['DEMO-7', `${JIRA}/wiki/spaces/ENG/pages/2001/Release+checklist`, 'DEMO-15', 'DEMO-3']) {
    await action('new-tab', null, 500);
    await action('go', key);
  }
  // The issue in front; Confluence looked at a moment ago; the others asleep (dimmed).
  let s = await action('activate', tabId((await ui('state')), /DEMO-12$/), 500);
  s = await action('test-sleep-after', 0.02, 2500);
  await action('test-sleep-after', 0, 300);
  s = await action('activate', tabId(s, /wiki/), 1500);
  await action('activate', tabId(s, /DEMO-12$/), 1500);
}, 'jira-tabs.png');

const GITLAB = 'https://gitlab.com';
await run('gitlab', GITLAB, 'MAP gitlab.com 127.0.0.1:4443', async () => {
  await action('go', 'example-group/shop!42');
  for (const ref of ['example-group/shop#17', 'example-group/shop!40', 'example-group&3']) {
    await action('new-tab', null, 500);
    await action('go', ref);
  }
  let s = await action('activate', tabId((await ui('state')), /merge_requests\/42$/), 500);
  s = await action('test-sleep-after', 0.02, 2500);
  await action('test-sleep-after', 0, 300);
  s = await action('activate', tabId(s, /issues\/17$/), 1500);
  await action('activate', tabId(s, /merge_requests\/42$/), 1500);
}, 'gitlab-tabs.png');

rmSync(work, { recursive: true, force: true });
process.exit(0);
