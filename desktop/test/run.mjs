// Drives Jira Tabs and GitLab Tabs (from source, or a packaged binary) against fake sites:
// https://test.atlassian.net:4443 and https://gitlab.test:4443, both served here, so no real
// site or account is used. Filling from 1Password uses ./fake-op, never the real tool.
// Usage (from the desktop folder): node test/run.mjs [all|first|jira|gitlab] [packaged binary]
//   all (the default) runs the first-launch, Jira Tabs and GitLab Tabs checks.
//   A packaged binary is one app, so pass the suites that match it: "first" and "jira" for
//   Jira Tabs, "gitlab" for GitLab Tabs.
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, chmodSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCert } from './cert.mjs';

const [, , whichArg = 'all', packagedBin] = process.argv;
const which = whichArg === 'both' ? 'all' : whichArg;
if (!['all', 'first', 'jira', 'gitlab'].includes(which)) { console.error('Usage: node test/run.mjs [all|first|jira|gitlab] [packaged binary]'); process.exit(64); }
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
// Everything the run writes (certificate, app data, screenshots) goes in one temporary folder,
// removed afterwards unless a check failed.
const work = mkdtempSync(path.join(os.tmpdir(), 'jira-tabs-test-'));
const cert = makeCert(work);
const JIRA = 'https://test.atlassian.net:4443';
const GITLAB = 'https://gitlab.test:4443';
const PORT = 9336;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      ${JSON.stringify(detail)}`}`); };

// ---------- fake sites ----------

const page = (title, links, pathname) => `<!doctype html><title>${title}</title>
<body style="font:14px sans-serif;padding:20px"><h1>${pathname}</h1>
<p>${links.map(([id, href, text, target]) => `<a id="${id}" href="${href}"${target ? ` target="${target}"` : ''}><span>${text}</span></a>`).join(' · ')}</p>
<p>Find me: needle needle needle</p>
<script>document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target || e.metaKey || e.ctrlKey || e.button !== 0 || new URL(a.href).origin !== location.origin) return;
  e.preventDefault(); history.pushState({}, '', a.href); document.querySelector('h1').textContent = location.pathname;
});</script>`;

const hits = []; // host + path of every request
const server = https.createServer(cert, (req, res) => {
  const host = (req.headers.host || '').split(':')[0];
  const u = new URL(req.url, `https://${req.headers.host}`);
  hits.push(host + u.pathname);
  const send = (html) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); };
  if (host === 'test.atlassian.net') {
    if (u.pathname === '/login') {
      return send(`<!doctype html><title>Log in</title><body><form onsubmit="return false">
<label>Email <input id="email" type="email" name="username" autocomplete="username"></label>
<label>Password <input id="password" type="password" name="password"></label>
<input id="hidden" type="password" style="display:none"> <input id="search" type="search" placeholder="Search">
</form><script>let n = 0; document.addEventListener('input', () => { document.body.dataset.inputs = ++n; });</script>`);
    }
    if (u.pathname === '/login/otp') {
      return send(`<!doctype html><title>Verify</title><body><form onsubmit="return false">
<label>Verification code <input id="code" inputmode="numeric" autocomplete="one-time-code"></label></form>`);
    }
    if (u.pathname === '/browse/OLD-1') { res.writeHead(302, { Location: '/browse/ABC-1' }); return res.end(); }
    if (u.pathname === '/') { res.writeHead(302, { Location: '/jira/for-you' }); return res.end(); }
    const key = /^\/browse\/([A-Z]+-\d+)$/i.exec(u.pathname)?.[1]?.toUpperCase();
    const pageId = /^\/wiki\/spaces\/ENG\/pages\/(\d+)/.exec(u.pathname)?.[1];
    return send(page(key ? `[${key}] Summary of ${key} - Jira` : pageId ? `Page ${pageId} - Engineering - Confluence` : u.pathname === '/jira/for-you' ? 'For you - Jira' : `Jira ${u.pathname}`, [
      ['to2', `${JIRA}/browse/ABC-2`, 'ABC-2'], ['to4', '/browse/ABC-4', 'ABC-4'], ['blank', '/browse/ABC-1', 'ABC-1 (new tab)', '_blank'],
      ['self', `${u.pathname}?focusedCommentId=7`, 'comment here'], ['board', '/jira/software/projects/ABC/boards/1', 'board'],
      ['foryou', '/jira/for-you', 'For you'], ['ext', 'https://example.com/docs', 'example.com'],
      ['extblank', 'https://example.org/', 'example.org (new tab)', '_blank'], ['gitlab', 'https://gitlab.com/grp/proj/-/merge_requests/1', 'GitLab MR'],
      ['conf111', '/wiki/spaces/ENG/pages/111/Page+One', 'Confluence page 111'], ['confold', '/wiki/pages/viewpage.action?pageId=111', 'page 111 (old link)'],
      ['confedit', '/wiki/spaces/ENG/pages/edit-v2/111', 'edit page 111'], ['conf222', '/wiki/spaces/ENG/pages/222', 'Confluence page 222'],
      ['space', '/wiki/spaces/ENG/overview', 'ENG space'],
      ['to7', '/browse/ABC-7', 'ABC-7'], ['to8', '/browse/ABC-8', 'ABC-8'], ['to9', '/browse/ABC-9', 'ABC-9'],
      ['conf333', '/wiki/spaces/ENG/pages/333', 'Confluence page 333'],
    ], u.pathname));
  }
  if (host === 'gitlab.test') {
    const m = /^\/(.+?)\/-\/(issues|merge_requests|epics|work_items)\/(\d+)/.exec(u.pathname);
    return send(page(m ? `${m[2]} ${m[3]} · ${m[1]} · GitLab` : `GitLab ${u.pathname}`, [
      ['issue2', '/grp/proj/-/issues/2', 'issue #2'], ['workitem2', '/grp/proj/-/work_items/2', 'work item 2'],
      ['diffs', '/grp/proj/-/merge_requests/1/diffs', 'MR !1 changes'], ['epic', '/groups/grp/-/epics/3', 'epic &3'],
      ['pipeline', '/grp/proj/-/pipelines/99', 'pipeline'], ['ext', 'https://example.com/docs', 'example.com'],
      ['jira', `${JIRA}/browse/ABC-1`, 'Jira ABC-1'], ['issue5', '/grp/proj/-/issues/5', 'issue #5'],
      ['mr6', '/grp/proj/-/merge_requests/6', 'MR !6'],
    ], u.pathname));
  }
  res.writeHead(404); res.end();
}).listen(4443, '127.0.0.1');

// ---------- driving the app ----------

const electronBin = packagedBin || path.join(appDir, 'node_modules', '.bin', 'electron');
const appArgs = packagedBin ? [] : ['.'];
const switches = ['--host-resolver-rules=MAP test.atlassian.net 127.0.0.1, MAP gitlab.test 127.0.0.1', '--ignore-certificate-errors'];
let appProc, appLog = '', ws, id = 0, env, SITE;
const pending = new Map();
const sessions = new Map();

function launch() {
  appProc = spawn(electronBin, [...appArgs, `--remote-debugging-port=${PORT}`, ...switches], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  appProc.stdout.on('data', (d) => (appLog += d));
  appProc.stderr.on('data', (d) => (appLog += d));
}
async function connect() {
  let ver;
  for (let i = 0; i < 80 && !ver; i++) { await sleep(250); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
  if (!ver) throw new Error('app did not start:\n' + appLog);
  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  sessions.clear();
  for (let i = 0; i < 60; i++) { if ((await ui('state.tabs.length').catch(() => 0)) > 0) break; await sleep(250); }
  await sleep(1500);
}
async function stop() {
  if (!appProc) return;
  appProc.kill();
  // An app that doesn't quit within 15 s (e.g. stuck on an error dialog) fails the run.
  const quit = await Promise.race([
    new Promise((r) => (appProc.exitCode !== null ? r(true) : appProc.once('exit', () => r(true)))),
    sleep(15_000).then(() => false),
  ]);
  if (!quit) {
    failures++;
    log(`FAIL  the app quits when asked\n      ${JSON.stringify(appLog.slice(-600))}`);
    appProc.kill('SIGKILL');
  }
  ws?.close();
  await sleep(500);
}
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const n = ++id;
  const t = setTimeout(() => { pending.delete(n); reject(new Error(`CDP ${method} timed out`)); }, 10_000);
  pending.set(n, (m) => { clearTimeout(t); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result); });
  ws.send(JSON.stringify({ id: n, method, params, sessionId }));
});
const targets = async () => (await send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
const attach = async (targetId) => {
  if (!sessions.has(targetId)) sessions.set(targetId, (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId);
  return sessions.get(targetId);
};
const evalIn = async (targetId, expression, userGesture = false) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, await attach(targetId));
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const uiTarget = async () => (await targets()).find((t) => t.url.startsWith('file:') && t.url.endsWith('/ui/index.html'));
const ui = async (expr) => evalIn((await uiTarget()).targetId, expr);
const state = async () => ui('state');
const action = async (name, arg, wait = 1500) => { await ui(`jiraTabs.action(${JSON.stringify(name)}, ${JSON.stringify(arg ?? null)})`); await sleep(wait); return state(); };
const rel = (u) => (u || '').replace(SITE, '') || '/';
const order = (s) => s.tabs.map((t) => (t.url ? rel(t.url) : 'blank') + (t.pinned ? '*' : ''));
const active = (s) => { const t = s.tabs.find((x) => x.id === s.activeId); return t ? (t.url ? rel(t.url) : 'blank') : null; };
const tabAt = (s, p) => s.tabs.find((t) => rel(t.url) === p);
const pageFor = async (pathname) => (await targets()).find((t) => t.url === SITE + pathname);
const click = async (pathname, selector, modifiers = 0, wait = 1500) => {
  const t = await pageFor(pathname);
  if (!t) throw new Error(`no page for ${pathname}`);
  const s = await attach(t.targetId);
  // Synthetic mouse events only reach a page that thinks it has focus; the test window usually
  // doesn't (it opens behind whatever you're doing).
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
  const [x, y] = await evalIn(t.targetId, `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers }, s);
  await sleep(wait);
  return state();
};
const hover = async (pathname, selector, wait = 1000) => {
  const t = await pageFor(pathname);
  if (!t) throw new Error(`no page for ${pathname}`);
  const s = await attach(t.targetId);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }, s);
  const [x, y] = await evalIn(t.targetId, `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, s);
  await sleep(wait);
  return state();
};
const inPage = async (pathname, expr, wait = 1500) => {
  const t = await pageFor(pathname);
  if (!t) throw new Error(`no page for ${pathname}`);
  await evalIn(t.targetId, expr, true);
  await sleep(wait);
  return state();
};
const secondInstance = async (link) => {
  const r = spawnSync(electronBin, [...appArgs, ...switches, link], { cwd: appDir, env, timeout: 20_000 });
  await sleep(2000);
  return { exit: r.status, state: await state() };
};

// ---------- Jira Tabs ----------

async function jiraSuite() {
  log('\n== Jira Tabs');
  SITE = JIRA;
  const userData = mkdtempSync(path.join(work, 'jira-user-'));
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: JIRA, pinned: [`${JIRA}/jira/for-you`] }));
  const fakeOp = path.join(work, 'fake-op');
  const fakeOpNoMatch = path.join(work, 'fake-op-nomatch');
  copyFileSync(path.join(here, 'fake-op'), fakeOp);
  copyFileSync(fakeOp, fakeOpNoMatch);
  chmodSync(fakeOp, 0o755);
  chmodSync(fakeOpNoMatch, 0o755);
  const opLog = path.join(userData, 'op.log');
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'jira' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_TEST_PARTNER: '1', TABS_TEST_OP: fakeOp, FAKE_OP_LOG: opLog };
  launch();
  try {
    await connect();
    let s = await state();
    check('starts with the pinned For you tab', order(s).join() === '/jira/for-you*' && active(s) === '/jira/for-you', order(s));
    const ua = await evalIn((await pageFor('/jira/for-you')).targetId, 'navigator.userAgent');
    check('looks like Chrome to sign-in pages', /Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/.test(ua) && !/Electron|Tabs/.test(ua), ua);

    s = await action('go', 'abc-1');
    check('typing an issue key on the pinned tab opens it in a new tab', order(s).join() === '/jira/for-you*,/browse/ABC-1' && active(s) === '/browse/ABC-1', order(s));

    s = await click('/browse/ABC-1', '#to2');
    check('a link to another issue opens it in a new tab; the issue you were on stays', order(s).join() === '/jira/for-you*,/browse/ABC-1,/browse/ABC-2' && active(s) === '/browse/ABC-2', order(s));

    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await click('/browse/ABC-1', '#to2');
    check('a link to an issue that has a tab switches to it', order(s).length === 3 && active(s) === '/browse/ABC-2', order(s));

    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await click('/browse/ABC-1', '#to4', 4 /* Cmd */);
    check('Cmd-click opens a background tab after the tabs opened from this one', order(s).join() === '/jira/for-you*,/browse/ABC-1,/browse/ABC-2,/browse/ABC-4' && active(s) === '/browse/ABC-1', order(s));
    s = await click('/browse/ABC-1', '#to4', 4);
    check('Cmd-click on an issue that has a tab: no duplicate', order(s).length === 4, order(s));
    s = await click('/browse/ABC-1', '#blank');
    check('a new-tab link to the issue you are on: nothing new', order(s).length === 4 && active(s) === '/browse/ABC-1', order(s));

    s = await inPage('/browse/ABC-1', `history.pushState({}, '', '/browse/ABC-2')`);
    check('Jira moving a tab to an open issue in-page: goes back, switches', !!tabAt(s, '/browse/ABC-1') && active(s) === '/browse/ABC-2' && order(s).length === 4, order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await inPage('/browse/ABC-1', `history.pushState({}, '', '/browse/ABC-5')`);
    check('Jira moving a tab to a new issue in-page: goes back, opens a new tab', !!tabAt(s, '/browse/ABC-1') && active(s) === '/browse/ABC-5' && order(s).length === 5, order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await inPage('/browse/ABC-1', `location.href = '/browse/ABC-2'`);
    check('a full page load to an open issue is stopped and switches', !!tabAt(s, '/browse/ABC-1') && active(s) === '/browse/ABC-2' && order(s).length === 5, order(s));

    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await click('/browse/ABC-1', '#board');
    check('a link to another Jira page (board) opens in the same tab', order(s)[1] === '/jira/software/projects/ABC/boards/1' && order(s).length === 5, order(s));
    s = await action('back');
    check('Back returns to the issue', order(s)[1] === '/browse/ABC-1', order(s));
    s = await click('/browse/ABC-1', '#self');
    check('a comment link on the same issue stays in the tab', order(s)[1] === '/browse/ABC-1?focusedCommentId=7' && order(s).length === 5, order(s));
    await action('back');

    s = await click('/browse/ABC-1', '#ext');
    check('a link to another website opens in the browser', s.testOpenedExternally.at(-1) === 'https://example.com/docs' && order(s).length === 5, s.testOpenedExternally);
    s = await click('/browse/ABC-1', '#extblank');
    check('a new-tab link to another website opens in the browser', s.testOpenedExternally.at(-1) === 'https://example.org/', s.testOpenedExternally);
    s = await click('/browse/ABC-1', '#gitlab');
    check('a GitLab link goes to GitLab Tabs when it is installed', s.testOpenedExternally.at(-1) === `gitlab-tabs://open?url=${encodeURIComponent('https://gitlab.com/grp/proj/-/merge_requests/1')}`, s.testOpenedExternally.at(-1));

    s = await action('go', 'ABC-4');
    check('typing the key of an open issue switches to it', active(s) === '/browse/ABC-4' && order(s).length === 5, order(s));
    s = await action('new-tab');
    check('New Tab is an empty tab next to the current one', order(s).length === 6 && active(s) === 'blank' && s.tabs.find((t) => t.id === s.activeId).title === 'New Tab', order(s));
    s = await action('go', 'ABC-2');
    check('typing an open issue into a new tab switches to it and drops the empty tab', order(s).length === 5 && active(s) === '/browse/ABC-2', order(s));

    // Pinned tab
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await click('/browse/ABC-1', '#foryou');
    check('a link to For you switches to the pinned tab', order(s).length === 5 && active(s) === '/jira/for-you' && !!tabAt(s, '/browse/ABC-1'), order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await action('home');
    check('Home goes to the pinned tab', active(s) === '/jira/for-you', active(s));
    s = await click('/jira/for-you', '#board');
    check('a link clicked in the pinned tab opens a new tab; the pinned tab stays on For you', !!tabAt(s, '/jira/for-you')?.pinned && active(s) === '/jira/software/projects/ABC/boards/1' && order(s).length === 6, order(s));
    await action('close', tabAt(s, '/jira/software/projects/ABC/boards/1').id, 500);
    await action('home', null, 500);
    s = await inPage('/jira/for-you', `history.pushState({}, '', '/jira/dashboards')`);
    check('Jira moving the pinned tab elsewhere in-page: it goes back, the page opens in a new tab', !!tabAt(s, '/jira/for-you')?.pinned && active(s) === '/jira/dashboards' && order(s).length === 6, order(s));
    await action('close', tabAt(s, '/jira/dashboards').id, 500);
    await action('activate', tabAt(await state(), '/browse/ABC-1').id, 500);
    s = await inPage('/browse/ABC-1', `location.href = '/'`, 2500);
    check('a page that redirects to For you (Jira home) switches to the pinned tab instead', order(s).length === 5 && active(s) === '/jira/for-you' && !!tabAt(s, '/browse/ABC-1'), order(s));

    const abc4 = tabAt(s, '/browse/ABC-4');
    s = await action('pin', { id: abc4.id, on: true }, 500);
    check('pinning a tab moves it next to the other pinned tabs', order(s)[1] === '/browse/ABC-4*', order(s));
    s = await action('close', abc4.id, 500);
    check('a pinned tab can’t be closed', order(s).includes('/browse/ABC-4*'), order(s));
    s = await action('move', { id: tabAt(s, '/browse/ABC-2').id, index: 0 }, 500);
    check('an unpinned tab can’t be dragged in front of pinned tabs', order(s)[0] === '/jira/for-you*' && order(s)[1] === '/browse/ABC-4*' && order(s)[2] === '/browse/ABC-2', order(s));

    let r = await secondInstance('jira-tabs://ABC-1');
    check('a jira-tabs:// link for an open issue switches to it', r.state.tabs.length === 5 && active(r.state) === '/browse/ABC-1', order(r.state));
    r = await secondInstance(`jira-tabs://open?url=${encodeURIComponent(JIRA + '/browse/ABC-6')}`);
    check('a jira-tabs://open?url= link for a new issue opens a tab', active(r.state) === '/browse/ABC-6' && r.state.tabs.length === 6, order(r.state));
    r = await secondInstance(`${JIRA}/browse/ABC-2`);
    check('a Jira https link from another app reuses the open tab', r.state.tabs.length === 6 && active(r.state) === '/browse/ABC-2', order(r.state));
    r = await secondInstance(`jira-tabs://open?url=${encodeURIComponent('https://evil.example/login')}`);
    check('a jira-tabs:// link to another website is ignored', r.state.tabs.length === 6, order(r.state));
    r = await secondInstance('jira-tabs://OLD-1');
    check('a moved issue redirecting to an open one closes and switches', r.state.tabs.length === 6 && active(r.state) === '/browse/ABC-1', order(r.state));

    s = await action('close', tabAt(r.state, '/browse/ABC-6').id);
    check('closing a tab', !tabAt(s, '/browse/ABC-6'), order(s));
    s = await action('reopen');
    check('reopening the closed tab', !!tabAt(s, '/browse/ABC-6'), order(s));

    // Confluence, on the same site
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    const n = s.tabs.length;
    s = await click('/browse/ABC-1', '#conf111');
    check('Confluence: a link to a page opens it in a new tab', active(s) === '/wiki/spaces/ENG/pages/111/Page+One' && s.tabs.length === n + 1 && /Confluence/.test(s.tabs.find((t) => t.id === s.activeId).title), order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    s = await click('/browse/ABC-1', '#confold');
    check('Confluence: an old-style link to the same page switches to its tab', active(s) === '/wiki/spaces/ENG/pages/111/Page+One' && s.tabs.length === n + 1, order(s));
    s = await click('/wiki/spaces/ENG/pages/111/Page+One', '#confedit');
    check('Confluence: editing the page stays in its tab', active(s) === '/wiki/spaces/ENG/pages/edit-v2/111' && s.tabs.length === n + 1, order(s));
    await action('back');
    s = await click('/wiki/spaces/ENG/pages/111/Page+One', '#conf222');
    check('Confluence: a link to another page opens a new tab', active(s) === '/wiki/spaces/ENG/pages/222' && s.tabs.length === n + 2 && !!tabAt(s, '/wiki/spaces/ENG/pages/111/Page+One'), order(s));
    await action('activate', tabAt(s, '/wiki/spaces/ENG/pages/111/Page+One').id, 500);
    s = await click('/wiki/spaces/ENG/pages/111/Page+One', '#space');
    check('Confluence: a link to the space overview opens in the same tab', active(s) === '/wiki/spaces/ENG/overview' && s.tabs.length === n + 2, order(s));
    await action('back');

    await action('activate', tabAt(s, '/browse/ABC-1').id, 800);
    s = await action('find', { text: 'needle' }, 1000);
    check('find in page counts matches', s.find?.matches === 3, s.find);
    await action('stop-find', null, 300);

    const shot = await send('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 1280, height: 78, scale: 1 } }, await attach((await uiTarget()).targetId));
    writeFileSync(path.join(work, 'jira-ui.png'), Buffer.from(shot.data, 'base64'));

    const before = order(await state());
    const activeBefore = active(await state());
    await sleep(1500);
    await stop();
    launch();
    await connect();
    s = await state();
    check('tabs, pins and the active tab come back after a restart', order(s).join() === before.join() && active(s) === activeBefore, { before, after: order(s), activeBefore, activeAfter: active(s) });

    // Unused tabs close by themselves (the limit is set to 6 seconds here).
    const current = s.tabs.find((t) => t.id === s.activeId);
    const [unsaved, recent] = s.tabs.filter((t) => !t.pinned && t.id !== s.activeId && /^\/browse\/[A-Z]+-\d+$/.test(rel(t.url)));
    const label = (t) => rel(t.url) + (t.pinned ? '*' : '');
    const keep = [...s.tabs.filter((t) => t.pinned), current, unsaved, recent].map(label);
    const others = s.tabs.length - keep.length;
    await action('activate', unsaved.id, 1500);
    await click(rel(unsaved.url), 'h1', 0, 300);
    await inPage(rel(unsaved.url), `addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; }); true`, 300);
    await action('activate', current.id, 300);
    await sleep(7000);
    await action('activate', recent.id, 800);
    await action('activate', current.id, 300);
    s = await action('test-close-after', 0.1, 3000);
    check('unused tabs close; the tab you are on, pinned tabs, a page with unsaved changes and a tab you just looked at stay',
      others > 0 && s.tabs.length === keep.length && order(s).every((o) => keep.includes(o)) && active(s) === rel(current.url),
      { keep, others, after: order(s) });
    check('the setting is saved', JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).closeUnusedTabsAfterMinutes === 0.1);
    await sleep(4000);
    s = await state();
    check('the tab you looked at closes once it has been unused long enough; the unsaved page still stays',
      !tabAt(s, rel(recent.url)) && !!tabAt(s, rel(unsaved.url)) && s.tabs.length === keep.length - 1, order(s));
    s = await action('reopen');
    check('Reopen Closed Tab brings it back', active(s) === rel(recent.url), order(s));
    s = await action('test-close-after', 0, 300);
    check('Never turns it off', JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).closeUnusedTabsAfterMinutes === 0);

    // Issues load when you point at a link to them.
    const on = active(s);
    const count = (p) => hits.filter((h) => h === `test.atlassian.net${p}`).length;
    s = await hover(on, '#to7');
    check('pointing at an issue link loads it out of sight', count('/browse/ABC-7') === 1 && !tabAt(s, '/browse/ABC-7') && !!(await pageFor('/browse/ABC-7')), { hits: count('/browse/ABC-7'), order: order(s) });
    s = await click(on, '#to7', 0, 400);
    const t7 = s.tabs.find((t) => t.id === s.activeId);
    check('clicking it shows the loaded page as the new tab without loading it again', active(s) === '/browse/ABC-7' && count('/browse/ABC-7') === 1 && /ABC-7/.test(t7.title) && !t7.loading, { hits: count('/browse/ABC-7'), t7 });
    const tabCount = s.tabs.length;
    s = await click('/browse/ABC-7', '#self', 0, 800);
    check('the tab works as usual afterwards', active(s) === '/browse/ABC-7?focusedCommentId=7' && s.tabs.length === tabCount, order(s));
    await action('activate', tabAt(s, on).id, 500);
    await hover(on, '#conf333');
    check('Confluence pages are not loaded ahead', count('/wiki/spaces/ENG/pages/333') === 0, hits.slice(-5));
    await hover(on, '#to8');
    const loadedAhead = !!(await pageFor('/browse/ABC-8'));
    await hover(on, '#space', 5000);
    s = await state();
    check('an issue pointed at but not clicked is dropped after a while', loadedAhead && !(await pageFor('/browse/ABC-8')) && !tabAt(s, '/browse/ABC-8'), { loadedAhead });
    await action('test-preload', false, 300);
    await hover(on, '#to9');
    check('turning it off stops it', count('/browse/ABC-9') === 0 && JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).preloadLinks === false);

    // Filling sign-ins from 1Password (fake-op stands in for its command-line tool).
    const field = async (pathname, expr) => evalIn((await pageFor(pathname)).targetId, expr);
    await action('go', `${JIRA}/login`);
    s = await action('test-fill');
    const login = await field('/login', '[email.value, password.value === "test-password-1", hidden.value, document.body.dataset.inputs]');
    check('fills the username and password from 1Password', s.testNotices.at(-1) === 'filled' && login[0] === 'tester@example.com' && login[1] && login[3] === '2', { notice: s.testNotices.at(-1), login });
    check('leaves hidden fields alone', login[2] === '', login[2] ? '(hidden field was filled)' : '');
    check('asks 1Password for that one sign-in', readFileSync(opLog, 'utf8').includes('item get a1 --vault v1 --format json --reveal'), readFileSync(opLog, 'utf8'));
    await action('go', `${JIRA}/login/otp`);
    s = await action('test-fill');
    check('fills a one-time code', s.testNotices.at(-1) === 'filled' && (await field('/login/otp', 'code.value')) === '123456', s.testNotices.at(-1));
    await action('go', `${JIRA}/login`);
    s = await action('test-fill', { op: fakeOpNoMatch });
    check('nothing is filled without a sign-in saved for the site', /no sign-in saved for test\.atlassian\.net/.test(s.testNotices.at(-1)) && (await field('/login', 'email.value + password.value')) === '', s.testNotices.at(-1));
    s = await action('test-fill', { op: 'none' });
    check('without the 1Password command-line tool it explains how to set it up', /install 1Password’s command-line tool/.test(s.testNotices.at(-1)), s.testNotices.at(-1));
    await action('go', `${JIRA}/jira/dashboards`);
    s = await action('test-fill');
    check('a page without a sign-in form: nothing to fill', /no sign-in form/.test(s.testNotices.at(-1)), s.testNotices.at(-1));

    // Sleeping tabs (the time is set to 3 seconds here).
    const asleepList = (st) => st.tabs.map((t) => `${label(t)}${t.asleep ? ' (asleep)' : ''}`);
    s = await state();
    const sleeper = s.tabs.find((t) => !t.pinned && t.id !== s.activeId && /^\/browse\/ABC-7/.test(rel(t.url)));
    s = await action('test-sleep-after', 0.05, 4500);
    const notActive = s.tabs.filter((t) => !t.pinned && t.id !== s.activeId);
    check('unused tabs go to sleep; the tab you are on, pinned tabs and a page with unsaved changes stay awake',
      notActive.length >= 2 && notActive.filter((t) => t.id !== unsaved.id).every((t) => t.asleep) &&
      !s.tabs.find((t) => t.id === unsaved.id)?.asleep && s.tabs.filter((t) => t.pinned || t.id === s.activeId).every((t) => !t.asleep),
      asleepList(s));
    check('a sleeping tab keeps its title and its page is closed',
      !!sleeper && /ABC-7/.test(s.tabs.find((t) => t.id === sleeper.id)?.title) && !(await pageFor(rel(sleeper.url))), asleepList(s));
    const loadsBefore = count('/browse/ABC-7');
    s = await action('activate', sleeper.id, 1500);
    check('opening a sleeping tab reloads its page', !s.tabs.find((t) => t.id === sleeper.id).asleep && active(s).startsWith('/browse/ABC-7') &&
      count('/browse/ABC-7') === loadsBefore + 1 && !!(await pageFor(rel(sleeper.url))), { loads: count('/browse/ABC-7') - loadsBefore, tabs: asleepList(s) });
    await click(rel(sleeper.url), '#to8', 0, 1500);
    await action('activate', sleeper.id, 4500);
    s = await state();
    const wasAsleep = !!tabAt(s, '/browse/ABC-8')?.asleep;
    const tabsBefore = s.tabs.length;
    s = await click(rel(sleeper.url), '#to8', 0, 1500);
    check('a link to an issue whose tab is asleep switches to that tab and wakes it',
      wasAsleep && active(s) === '/browse/ABC-8' && s.tabs.length === tabsBefore && !tabAt(s, '/browse/ABC-8').asleep, { wasAsleep, tabs: asleepList(s) });

    await sleep(1500);
    await stop();
    launch();
    await connect();
    s = await state();
    const restored = s.tabs.filter((t) => !t.pinned && t.id !== s.activeId);
    check('after a restart, tabs other than the one you were on start asleep, with their titles',
      restored.length > 0 && restored.every((t) => t.asleep) && restored.some((t) => /Summary of ABC-7/.test(t.title)) &&
      !(await pageFor(rel(sleeper.url))) && active(s) === '/browse/ABC-8', asleepList(s));
    s = await action('test-close-after', 0.05, 4500);
    check('sleeping tabs close too, once the close time has passed', s.tabs.every((t) => t.pinned || t.id === s.activeId), asleepList(s));
  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

// ---------- First launch of a public build (no config.local.json) ----------

async function firstLaunchSuite() {
  log('\n== First launch');
  SITE = JIRA;
  const userData = mkdtempSync(path.join(work, 'first-user-'));
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'jira' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_NO_LOCAL_CONFIG: '1' };
  launch();
  try {
    let ver;
    for (let i = 0; i < 80 && !ver; i++) { await sleep(250); ver = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
    ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    sessions.clear();
    let s;
    for (let i = 0; i < 40; i++) { s = await ui('state').catch(() => null); if (s && (s.setup || s.tabs.length)) break; await sleep(250); }
    check('without a site it asks for one', s?.setup === true && s.tabs.length === 0, s && { setup: s.setup, tabs: s.tabs.length });
    s = await action('set-site', 'test.atlassian.net:4443', 3000);
    check('after you enter your site it opens with For you pinned', order(s).join() === '/jira/for-you*' && active(s) === '/jira/for-you' && !s.setup, order(s));
    const saved = JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    check('the site and pin are saved', saved.site === JIRA && saved.pinned?.[0] === `${JIRA}/jira/for-you`, saved);
  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

// ---------- GitLab Tabs ----------

async function gitlabSuite() {
  log('\n== GitLab Tabs');
  SITE = GITLAB;
  const userData = mkdtempSync(path.join(work, 'gitlab-user-'));
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: GITLAB, pinned: [] }));
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'gitlab' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_TEST_PARTNER: '1' };
  launch();
  try {
    await connect();
    let s = await state();
    check('starts on the GitLab home page, with GitLab wording', order(s).join() === '/' && s.profile.productName === 'GitLab Tabs' && (await ui('document.title')) === 'GitLab Tabs', { order: order(s), profile: s.profile });

    s = await action('go', 'grp/proj!1');
    check('typing group/project!1 opens that merge request', order(s).join() === '/grp/proj/-/merge_requests/1' && s.tabs[0].item === '!1', s.tabs);
    s = await click('/grp/proj/-/merge_requests/1', '#issue2');
    check('a link to an issue opens it in a new tab; the merge request stays', order(s).join() === '/grp/proj/-/merge_requests/1,/grp/proj/-/issues/2' && active(s) === '/grp/proj/-/issues/2', order(s));
    await action('activate', s.tabs[0].id, 500);
    s = await click('/grp/proj/-/merge_requests/1', '#issue2');
    check('a link to an issue that has a tab switches to it', order(s).length === 2 && active(s) === '/grp/proj/-/issues/2', order(s));
    await action('activate', s.tabs[0].id, 500);
    s = await click('/grp/proj/-/merge_requests/1', '#workitem2');
    check('a work item link for the same issue switches to it too', order(s).length === 2 && active(s) === '/grp/proj/-/issues/2', order(s));
    await action('activate', s.tabs[0].id, 500);
    s = await click('/grp/proj/-/merge_requests/1', '#diffs');
    check('the merge request’s Changes page stays in its tab', order(s).join() === '/grp/proj/-/merge_requests/1/diffs,/grp/proj/-/issues/2', order(s));
    s = await action('go', '#2');
    check('typing #2 on a merge request switches to issue 2 of the same project', active(s) === '/grp/proj/-/issues/2' && order(s).length === 2, order(s));
    await action('activate', s.tabs[0].id, 500);
    s = await click('/grp/proj/-/merge_requests/1/diffs', '#epic');
    check('a link to an epic opens a new tab', active(s) === '/groups/grp/-/epics/3' && order(s).length === 3, order(s));
    await action('activate', s.tabs[0].id, 500);
    s = await click('/grp/proj/-/merge_requests/1/diffs', '#pipeline');
    check('a link to a pipeline opens in the same tab', order(s)[0] === '/grp/proj/-/pipelines/99' && order(s).length === 3, order(s));
    await action('back');
    s = await click('/grp/proj/-/merge_requests/1/diffs', '#jira');
    check('a Jira link goes to Jira Tabs when it is installed', s.testOpenedExternally.at(-1) === `jira-tabs://open?url=${encodeURIComponent(JIRA + '/browse/ABC-1')}`, s.testOpenedExternally);
    s = await click('/grp/proj/-/merge_requests/1/diffs', '#ext');
    check('a link to another website opens in the browser', s.testOpenedExternally.at(-1) === 'https://example.com/docs', s.testOpenedExternally);

    await action('activate', s.tabs[2].id, 500);
    let r = await secondInstance('gitlab-tabs://grp/proj!1');
    check('a gitlab-tabs://group/project!1 link switches to the open merge request', r.state.tabs.length === 3 && active(r.state) === '/grp/proj/-/merge_requests/1/diffs', order(r.state));
    r = await secondInstance(`gitlab-tabs://open?url=${encodeURIComponent(GITLAB + '/grp/proj/-/issues/9')}`);
    check('a gitlab-tabs://open?url= link opens a new tab', active(r.state) === '/grp/proj/-/issues/9' && r.state.tabs.length === 4, order(r.state));

    s = await action('pin', { id: r.state.tabs[0].id, on: true }, 500);
    check('pinning the merge request tab', !!s.tabs[0].pinned, order(s));
    s = await click('/grp/proj/-/issues/9', '#diffs');
    check('a link to the pinned merge request switches to its pinned tab', active(s) === '/grp/proj/-/merge_requests/1/diffs' && order(s).length === 4, order(s));

    const shot = await send('Page.captureScreenshot', { clip: { x: 0, y: 0, width: 1280, height: 78, scale: 1 } }, await attach((await uiTarget()).targetId));
    writeFileSync(path.join(work, 'gitlab-ui.png'), Buffer.from(shot.data, 'base64'));

    const before = order(await state());
    await sleep(1500);
    await stop();
    launch();
    await connect();
    s = await state();
    check('tabs and the pin come back after a restart', order(s).join() === before.join() && !!s.tabs[0].pinned, { before, after: order(s) });

    // Issues and merge requests load when you point at a link to them.
    const gOn = active(s);
    const gCount = (p) => hits.filter((h) => h === `gitlab.test${p}`).length;
    s = await hover(gOn, '#mr6');
    check('pointing at a merge request link loads it out of sight', gCount('/grp/proj/-/merge_requests/6') === 1 && !tabAt(s, '/grp/proj/-/merge_requests/6') && !!(await pageFor('/grp/proj/-/merge_requests/6')), { hits: gCount('/grp/proj/-/merge_requests/6'), order: order(s) });
    s = await click(gOn, '#mr6', 0, 400);
    check('clicking it shows the loaded page as the new tab without loading it again', active(s) === '/grp/proj/-/merge_requests/6' && gCount('/grp/proj/-/merge_requests/6') === 1 && s.tabs.find((t) => t.id === s.activeId).item === '!6', { hits: gCount('/grp/proj/-/merge_requests/6'), order: order(s) });
    await action('activate', tabAt(s, gOn).id, 500);
    await hover(gOn, '#issue5');
    check('pointing at an issue link loads it too', gCount('/grp/proj/-/issues/5') === 1);
    const pipelineLoads = gCount('/grp/proj/-/pipelines/99');
    await hover(gOn, '#pipeline');
    check('other pages (a pipeline) are not loaded ahead', gCount('/grp/proj/-/pipelines/99') === pipelineLoads, hits.slice(-4));
  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

const killer = setTimeout(() => { log('TIMEOUT'); appProc?.kill(); process.exit(2); }, 900_000);
try {
  if (which === 'all' || which === 'first') await firstLaunchSuite();
  if (which === 'all' || which === 'jira') await jiraSuite();
  if (which === 'all' || which === 'gitlab') await gitlabSuite();
  log(`\n${failures ? failures + ' failed' : 'all passed'}`);
} catch (e) {
  log('ERROR', e.stack);
  log(appLog.slice(-1500));
  failures++;
} finally {
  clearTimeout(killer);
  appProc?.kill();
  server.close();
  await sleep(500);
  if (failures) log(`Screenshots and app output kept in ${work}`);
  else rmSync(work, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
}
