// Drives Jira Tabs 2 and GitLab Tabs 2 (from source, or a packaged binary) against fake sites:
// https://test.atlassian.net:4444 and https://gitlab.test:4444, both served here, with fake
// Jira and GitLab APIs for the light tabs, so no real site or account is used. Filling from
// 1Password uses ./fake-op, never the real tool.
// Usage (from the desktop folder): node test/run.mjs [all|first|jira|light|gitlab|gitlab-light] [packaged binary]
//   all (the default) runs every part. "gitlab" runs both GitLab parts.
//   A packaged binary is one app, so pass the parts that match it: "first", "jira" and "light"
//   for Jira Tabs 2, "gitlab" for GitLab Tabs 2.
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, chmodSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCert } from './cert.mjs';

const [, , whichArg = 'all', packagedBin] = process.argv;
const which = whichArg === 'both' ? 'all' : whichArg;
if (!['all', 'first', 'jira', 'light', 'gitlab', 'gitlab-light'].includes(which)) { console.error('Usage: node test/run.mjs [all|first|jira|light|gitlab|gitlab-light] [packaged binary]'); process.exit(64); }
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
// Everything the run writes (certificate, app data, screenshots) goes in one temporary folder,
// removed afterwards unless a check failed.
const work = mkdtempSync(path.join(os.tmpdir(), 'jira-tabs-test-'));
const cert = makeCert(work);
const JIRA = 'https://test.atlassian.net:4444';
const GITLAB = 'https://gitlab.test:4444';
const PORT = 9337;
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

// ---------- fake Jira API (for the light view) ----------

// While false the fake sites stop setting their sign-in cookies, so only a cookie the app kept
// from before a restart can sign you in.
let signInCookies = true;
const apiCalls = []; // { method, path, signedIn, xsrf, body }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const fakeStatus = (name, key) => ({ name, statusCategory: { key } });
const fakeIssue = (key) => {
  const brief = (k) => ({ key: k, fields: { summary: `Summary of ${k}`, status: fakeStatus('To Do', 'new'), issuetype: { name: 'Task', iconUrl: `${JIRA}/images/task.png` } } });
  return {
    key,
    id: String(10000 + Number(key.split('-')[1])),
    fields: {
      summary: `Summary of ${key}`, status: fakeStatus('To Do', 'new'),
      fixVersions: key === 'ABC-1' ? [{ name: '2.4.1', released: false, releaseDate: '2026-12-10' }] : [],
      issuetype: { name: 'Task', iconUrl: `${JIRA}/images/task.png` }, priority: { name: 'Medium', iconUrl: `${JIRA}/images/medium.png` },
      assignee: { displayName: 'Ada Lovelace', avatarUrls: {} }, reporter: { displayName: 'Grace Hopper', avatarUrls: {} },
      created: '2026-11-01T10:00:00.000+0000', updated: '2026-11-19T10:00:00.000+0000', labels: ['light'], components: [{ name: 'App' }],
      subtasks: key === 'ABC-1' ? [brief('ABC-11'), brief('ABC-12')] : [], parent: null,
      issuelinks: [{ type: { outward: 'blocks', inward: 'is blocked by' }, outwardIssue: brief('ABC-4') }],
      attachment: [{ filename: 'pic.png', size: 70, content: `${JIRA}/rest/api/3/attachment/content/1`, thumbnail: `${JIRA}/secure/thumbnail/1/pic.png`, mimeType: 'image/png' }],
      comment: { total: 2, comments: [
        { id: '1', author: { displayName: 'Ada Lovelace', avatarUrls: {} }, created: '2026-11-18T10:00:00.000+0000', body: null },
        { id: '2', author: { displayName: 'Grace Hopper', avatarUrls: {} }, created: '2026-11-19T09:00:00.000+0000', body: null },
      ] },
    },
    renderedFields: {
      description: `<p>See <a href="/browse/ABC-3">ABC-3</a>, the <a href="/jira/software/projects/ABC/boards/1">board</a> and <a href="https://example.com/docs">docs</a>.</p>
<p><img id="inline" src="/secure/attachment/1/pic.png" alt="pic" width="120" height="80"></p><script>window.pwned = 1</script><img id="evil" src="x" onerror="window.pwned = 2">`,
      comment: { comments: [{ id: '1', body: '<p>First comment</p>' }, { id: '2', body: '<p>Second comment</p>' }] },
    },
  };
};
function fakeJiraApi(req, res, u) {
  const signedIn = /(^|;\s*)tenant\.session\.token=fake-session/.test(req.headers.cookie || '');
  const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    apiCalls.push({ at: Date.now(), method: req.method, path: u.pathname, query: u.search, signedIn, xsrf: req.headers['x-atlassian-token'], origin: req.headers.origin, body });
    // Like Jira Cloud: a change made with the sign-in cookie must come from the site itself.
    if (req.method !== 'GET' && signedIn && req.headers.origin !== `https://${req.headers.host}`) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('XSRF check failed');
    }
    if (u.pathname.startsWith('/images/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    if (!signedIn) return json(401, { errorMessages: ['You are not logged in.'] });
    if (u.pathname.startsWith('/secure/') || u.pathname.startsWith('/rest/api/3/attachment/content/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    if (u.pathname === '/rest/api/3/myself') return json(200, { displayName: 'Tester' });
    // The site's fields: a team's own release field, and one that only sounds like it.
    if (u.pathname === '/rest/api/3/field') return json(200, [
      { id: 'fixVersions', name: 'Fix versions', custom: false },
      { id: 'customfield_11328', name: 'Release Version', custom: true },
      { id: 'customfield_11400', name: 'Release notes', custom: true },
    ]);
    if (u.pathname === '/rest/api/3/search/jql') {
      // Assignees of subtasks (parent = KEY) and linked issues (key in (...)).
      const who = { 'ABC-11': { displayName: 'Alan Turing', avatarUrls: {} }, 'ABC-12': null, 'ABC-4': { displayName: 'Grace Hopper', avatarUrls: {} } };
      const jql = u.searchParams.get('jql') || '';
      const keys = /^parent = ABC-1$/.test(jql) ? ['ABC-11', 'ABC-12'] : (/^key in \((.*)\)$/.exec(jql)?.[1].split(',') || []);
      return json(200, { issues: keys.map((k) => ({ key: k, fields: { assignee: who[k] ?? null } })) });
    }
    // Jira's development panel (here: one GitLab branch and merge request, for ABC-1 only).
    if (u.pathname === '/rest/dev-status/latest/issue/summary') {
      const mine = u.searchParams.get('issueId') === '10001';
      const by = mine ? { GitLab: { count: 1, name: 'GitLab' } } : {};
      return json(200, { summary: { branch: { overall: { count: mine ? 1 : 0 }, byInstanceType: by }, pullrequest: { overall: { count: mine ? 1 : 0 }, byInstanceType: by } } });
    }
    if (u.pathname === '/rest/dev-status/latest/issue/detail') {
      const q = u.searchParams;
      const instance = { type: 'GitLab', name: 'GitLab' };
      if (q.get('issueId') !== '10001' || q.get('applicationType') !== 'GitLab') return json(200, { detail: [] });
      if (q.get('dataType') === 'branch') return json(200, { detail: [{ branches: [{ name: 'feature/ABC-1-light', url: `${GITLAB}/grp/proj/-/tree/feature/ABC-1-light`, repository: { name: 'proj', url: `${GITLAB}/grp/proj` } }], pullRequests: [], _instance: instance }] });
      if (q.get('dataType') === 'pullrequest') return json(200, { detail: [{ branches: [], pullRequests: [{ id: '!6', name: 'MR 6 title', url: `${GITLAB}/grp/proj/-/merge_requests/6`, status: 'OPEN', source: { branch: 'feature/ABC-1-light' }, destination: { branch: 'main' } }], _instance: instance }] });
      return json(200, { detail: [] });
    }
    const m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(?:\/(transitions|comment))?$/.exec(u.pathname);
    if (!m) return json(404, { errorMessages: ['Not found'] });
    const [, key, sub] = m;
    if (key === 'ABC-401') return json(401, { errorMessages: ['You are not logged in.'] });
    if (key === 'ABC-404') return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    if (!sub) {
      const issue = fakeIssue(key);
      // Like Jira: a custom field comes back only when asked for.
      if ((u.searchParams.get('fields') || '').split(',').includes('customfield_11328')) issue.fields.customfield_11328 = key === 'ABC-1' ? 'AWS-RT97' : null;
      return json(200, issue);
    }
    if (sub === 'transitions' && req.method === 'GET') return json(200, { transitions: [{ id: '21', name: 'Start', to: fakeStatus('In Progress', 'indeterminate') }] });
    if (sub === 'transitions' && req.method === 'POST') return json(204);
    if (sub === 'comment' && req.method === 'POST') return json(201, { id: '2' });
    return json(405, {});
  });
}

// ---------- fake GitLab API (for the light view) ----------

const glCalls = []; // { method, path, signedIn, csrf, origin, body }
const glState = { closed: new Set(), approved: new Set(), ready: new Set() };
const CSRF = 'fake-csrf+/=';
const glPerson = (name, username) => ({ name, username, avatarUrl: username === 'grace' ? '/uploads/-/system/user/avatar/1/avatar.png' : null, webUrl: `${GITLAB}/${username}` });
const glRow = (iid, title, state, type, assignee) => ({
  iid, title, state, reference: type === 'Epic' ? `grp&${iid}` : `grp/proj#${iid}`, webUrl: type === 'Epic' ? `${GITLAB}/groups/grp/-/epics/${iid}` : `${GITLAB}/grp/proj/-/work_items/${iid}`,
  workItemType: { name: type }, widgets: assignee === undefined ? [{}] : [{ assignees: { nodes: assignee ? [{ name: assignee, avatarUrl: null }] : [] } }, {}],
});
function fakeGitlabIssue(path, iid, full) {
  const key = `${path}#${iid}`;
  const issue = {
    iid, title: `Issue ${iid} title`, state: glState.closed.has(key) ? 'closed' : 'opened',
    descriptionHtml: `<p>See <a href="/grp/proj/-/issues/2">#2</a>, the <a href="/grp/proj/-/pipelines/99">pipeline</a> and <a href="https://example.com/docs">docs</a>.</p>
<ul class="task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked disabled> done thing</li><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled> todo thing</li></ul>
<p><a href="/grp/proj/uploads/abc/pic.png"><img id="inline" class="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/grp/proj/uploads/abc/pic.png" alt="pic" width="120" height="80"></a></p><script>window.pwned = 1</script><img id="evil" src="x" onerror="window.pwned = 2">`,
    webUrl: `${GITLAB}/${path}/-/issues/${iid}`, createdAt: '2026-11-01T10:00:00Z', updatedAt: '2026-11-19T10:00:00Z', reference: `${path}#${iid}`, userNotesCount: 2,
    author: glPerson('Grace Hopper', 'grace'), assignees: { nodes: [glPerson('Ada Lovelace', 'ada')] },
    labels: { nodes: [{ title: 'bug', color: '#dc143c', textColor: '#FFFFFF' }, { title: 'sneaky', color: 'red;background:url(x)', textColor: '#fff' }] },
    milestone: { title: '19.7', webPath: '/groups/grp/-/milestones/1' },
    notes: { nodes: [
      { id: 'n1', bodyHtml: '<p>assigned to @ada</p>', system: true, internal: false, createdAt: '2026-11-18T10:00:00Z', author: glPerson('Ada Lovelace', 'ada') },
      { id: 'n2', bodyHtml: '<p>First comment</p>', system: false, internal: false, createdAt: '2026-11-18T11:00:00Z', author: glPerson('Grace Hopper', 'grace') },
      { id: 'n3', bodyHtml: '<p>Only for members</p>', system: false, internal: true, createdAt: '2026-11-18T12:00:00Z', author: glPerson('Ada Lovelace', 'ada') },
    ] },
    closedAt: null, dueDate: '2026-12-01', type: 'ISSUE', userPermissions: { updateIssue: true },
  };
  if (!full) return { project: { fullPath: path, issue } };
  Object.assign(issue, {
    status: { name: 'In dev', category: 'in_progress' },
    relatedMergeRequests: { nodes: [{ iid: '6', title: 'MR 6 title', state: 'opened', draft: true, reference: 'grp/proj!6', webUrl: `${GITLAB}/grp/proj/-/merge_requests/6`, assignees: { nodes: [{ name: 'Alan Turing', avatarUrl: null }] } }] },
  });
  const widgets = [{}, { linkedItems: { nodes: [{ linkType: 'blocks', workItem: glRow('2', 'Issue 2 title', 'OPEN', 'Issue', 'Grace Hopper') }] } },
    { parent: glRow('3', 'Epic 3 title', 'OPEN', 'Epic'), children: { nodes: [glRow('8', 'Task 8 title', 'CLOSED', 'Task', null)] } }];
  return { project: { fullPath: path, issue, workItems: { nodes: [{ widgets }] } } };
}
function fakeGitlabMr(path, iid) {
  const key = `${path}!${iid}`;
  const approved = glState.approved.has(key);
  return { project: { fullPath: path, mergeRequest: {
    iid, title: `MR ${iid} title`, descriptionHtml: '<p>Closes #5</p>', state: glState.closed.has(key) ? 'closed' : 'opened', draft: iid === '6' && !glState.ready.has(key),
    webUrl: `${GITLAB}/${path}/-/merge_requests/${iid}`, createdAt: '2026-11-02T10:00:00Z', updatedAt: '2026-11-20T10:00:00Z', reference: `${path}!${iid}`, userNotesCount: 1,
    author: glPerson('Grace Hopper', 'grace'), assignees: { nodes: [glPerson('Ada Lovelace', 'ada')] }, labels: { nodes: [] }, milestone: null,
    notes: { nodes: [{ id: 'm1', bodyHtml: '<p>Looks good</p>', system: false, internal: false, createdAt: '2026-11-20T09:00:00Z', author: glPerson('Alan Turing', 'alan') }] },
    mergedAt: null, sourceBranch: 'feature/light', targetBranch: 'main', reviewers: { nodes: [glPerson('Alan Turing', 'alan')] },
    headPipeline: { status: 'FAILED', path: `/${path}/-/pipelines/99` }, conflicts: false, diffStatsSummary: { additions: 12, deletions: 3, fileCount: 2 }, commitCount: 3,
    approved, approvalsRequired: 1, approvalsLeft: approved ? 0 : 1, approvedBy: { nodes: approved ? [glPerson('Tester', 'tester')] : [] },
    detailedMergeStatus: approved ? 'MERGEABLE' : 'NOT_APPROVED', userPermissions: { updateMergeRequest: true, canApprove: true },
  } } };
}
function fakeGitlabApi(req, res, u) {
  const signedIn = /(^|;\s*)_gitlab_session=fake-gl/.test(req.headers.cookie || '');
  const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const rawPath = req.url.split('?')[0];
    glCalls.push({ at: Date.now(), method: req.method, path: rawPath, signedIn, csrf: req.headers['x-csrf-token'], origin: req.headers.origin, token: req.headers['private-token'] || req.headers.authorization, body, query: u.searchParams.get('query'), variables: u.searchParams.get('variables') });
    if (rawPath.startsWith('/uploads/') || rawPath.includes('/uploads/')) {
      if (!signedIn && !rawPath.startsWith('/uploads/-/system/')) { res.writeHead(302, { Location: '/users/sign_in' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG);
    }
    // Like GitLab: a sign-in cookie counts for changes only with the page's CSRF token.
    const verified = req.method === 'GET' || req.headers['x-csrf-token'] === CSRF;
    const user = signedIn && verified;
    if (rawPath === '/api/graphql') {
      const q = req.method === 'GET' ? u.searchParams.get('query') || '' : JSON.parse(body || '{}').query || '';
      const vars = req.method === 'GET' ? JSON.parse(u.searchParams.get('variables') || '{}') : JSON.parse(body || '{}').variables || {};
      if (q.startsWith('mutation')) {
        if (!user) return json(200, { errors: [{ message: 'The resource that you are attempting to access does not exist or you don\'t have permission to perform this action' }] });
        const key = `${vars.path}!${vars.iid}`;
        if (vars.draft) glState.ready.delete(key); else glState.ready.add(key);
        return json(200, { data: { mergeRequestSetDraft: { errors: [] } } });
      }
      if (vars.path === 'grp/old' && /workItems|approvalsLeft/.test(q)) return json(200, { errors: [{ message: "Field 'workItems' doesn't exist on type 'Project'" }] });
      const currentUser = user && vars.iid !== '401' ? { username: 'tester' } : null;
      if (vars.iid === '404') return json(200, { data: { currentUser, project: { fullPath: vars.path, issue: null, mergeRequest: null } } });
      const data = q.includes('mergeRequest(iid') ? fakeGitlabMr(vars.path, vars.iid) : fakeGitlabIssue(vars.path, vars.iid, q.includes('workItems'));
      return json(200, { data: { currentUser, ...data } });
    }
    const m = /^\/api\/v4\/projects\/([^/]+)\/(issues|merge_requests)\/(\d+)(?:\/(notes|approve|unapprove))?$/.exec(rawPath);
    if (!m) return json(404, { message: '404 Not found' });
    if (!user) return json(401, { message: '401 Unauthorized' });
    const [, project, type, iid, sub] = m;
    const key = `${decodeURIComponent(project)}${type === 'issues' ? '#' : '!'}${iid}`;
    if (!sub && req.method === 'PUT') {
      const ev = JSON.parse(body || '{}').state_event;
      if (ev === 'close') glState.closed.add(key); else if (ev === 'reopen') glState.closed.delete(key);
      return json(200, { iid: Number(iid) });
    }
    if (sub === 'approve' && req.method === 'POST') { glState.approved.add(key); return json(201, {}); }
    if (sub === 'unapprove' && req.method === 'POST') { glState.approved.delete(key); return json(201, {}); }
    if (sub === 'notes' && req.method === 'POST') return json(201, { id: 9 });
    return json(405, { message: '405 Method Not Allowed' });
  });
}

const hits = []; // host + path of every request
const hitTimes = []; // when each of them came
const firstHit = (hostPath, from = 0) => { const i = hits.indexOf(hostPath, from); return i < 0 ? -Infinity : hitTimes[i]; };
// Rest the light view's idea of the mouse in its top-left corner, so a real pointer resting over
// the test window doesn't count as pointing at links in it.
// The image preview: whether it's open, its image's address, whether that loaded, its counter and name.
const previewState = () => inLight(`new Promise((r) => setTimeout(() => { const p = document.querySelector("#preview"); const i = p.querySelector(".preview-img");
  r({ open: !p.hidden, src: i?.getAttribute("src") || null, loaded: !!i && i.complete && i.naturalWidth === 1, count: p.querySelector(".preview-count")?.textContent || null, name: p.querySelector(".preview-name")?.textContent || null }); }, 300))`);
const key = (k) => inLight(`document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`, 500);
const parkMouse = async () => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }, await attach((await lightTarget()).targetId));
const server = https.createServer(cert, (req, res) => {
  const host = (req.headers.host || '').split(':')[0];
  const u = new URL(req.url, `https://${req.headers.host}`);
  hits.push(host + u.pathname);
  hitTimes.push(Date.now());
  // Jira pages sign you in (a session cookie); its API answers only with that cookie.
  const send = (html) => {
    res.writeHead(200, { 'Content-Type': 'text/html', ...(!signInCookies ? {} : host === 'test.atlassian.net' ? { 'Set-Cookie': 'tenant.session.token=fake-session; Path=/; Secure; HttpOnly; SameSite=Lax' } : {}),
      ...(signInCookies && host === 'gitlab.test' ? { 'Set-Cookie': '_gitlab_session=fake-gl; Path=/; Secure; HttpOnly; SameSite=Lax' } : {}) });
    res.end(host === 'gitlab.test' ? html.replace('<title>', `<meta name="csrf-token" content="${CSRF}">\n<title>`) : html);
  };
  if (host === 'test.atlassian.net' && (u.pathname.startsWith('/rest/') || u.pathname.startsWith('/secure/') || u.pathname.startsWith('/images/'))) {
    return fakeJiraApi(req, res, u);
  }
  if (host === 'test.atlassian.net') {
    if (u.pathname === '/login.jsp') { res.writeHead(302, { Location: '/login' }); return res.end(); }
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
    const key = /^(?:\/jira)?\/browse\/([A-Z]+-\d+)$/i.exec(u.pathname)?.[1]?.toUpperCase();
    const pageId = /^\/wiki\/spaces\/ENG\/pages\/(\d+)/.exec(u.pathname)?.[1];
    return send(page(key ? `[${key}] Summary of ${key} - Jira` : pageId ? `Page ${pageId} - Engineering - Confluence` : u.pathname === '/jira/for-you' ? 'For you - Jira' : `Jira ${u.pathname}`, [
      ['to2', `${JIRA}/browse/ABC-2`, 'ABC-2'], ['to4', '/browse/ABC-4', 'ABC-4'], ['blank', '/browse/ABC-1', 'ABC-1 (new tab)', '_blank'],
      ['self', `${u.pathname}?focusedCommentId=7`, 'comment here'], ['board', '/jira/software/projects/ABC/boards/1', 'board'],
      ['foryou', '/jira/for-you', 'For you'], ['ext', 'https://example.com/docs', 'example.com'],
      ['extblank', 'https://example.org/', 'example.org (new tab)', '_blank'], ['gitlab', 'https://gitlab.com/grp/proj/-/merge_requests/1', 'GitLab MR'],
      ['conf111', '/wiki/spaces/ENG/pages/111/Page+One', 'Confluence page 111'], ['confold', '/wiki/pages/viewpage.action?pageId=111', 'page 111 (old link)'],
      ['confedit', '/wiki/spaces/ENG/pages/edit-v2/111', 'edit page 111'], ['conf222', '/wiki/spaces/ENG/pages/222', 'Confluence page 222'],
      ['space', '/wiki/spaces/ENG/overview', 'ENG space'],
      ['jb8', '/jira/browse/ABC-8', 'ABC-8 (new address)'], ['cboard', '/jira/software/c/projects/ABC/boards/1', 'board (new address)'],
      ['sel9', '/jira/software/c/projects/ABC/boards/1?selectedIssue=ABC-9', 'board card ABC-9'],
      ['to7', '/browse/ABC-7', 'ABC-7'], ['to8', '/browse/ABC-8', 'ABC-8'], ['to9', '/browse/ABC-9', 'ABC-9'],
      ['conf333', '/wiki/spaces/ENG/pages/333', 'Confluence page 333'],
    ], u.pathname));
  }
  if (host === 'gitlab.test' && (u.pathname.startsWith('/api/') || u.pathname.includes('/uploads/'))) {
    return fakeGitlabApi(req, res, u);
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
}).listen(4444, '127.0.0.1');

// ---------- driving the app ----------

const electronBin = packagedBin || path.join(appDir, 'node_modules', '.bin', 'electron');
const appArgs = packagedBin ? [] : ['.'];
const switches = ['--host-resolver-rules=MAP test.atlassian.net 127.0.0.1, MAP gitlab.test 127.0.0.1', '--ignore-certificate-errors'];
let appProc, appLog = '', ws, id = 0, env, SITE;
const pending = new Map();
const sessions = new Map();

function launch(extra = []) {
  appProc = spawn(electronBin, [...appArgs, `--remote-debugging-port=${PORT}`, ...switches, ...extra], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: JIRA, pinned: [`${JIRA}/jira/for-you`], lightIssues: false }));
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
    check('a GitLab link goes to GitLab Tabs 2 when it is installed', s.testOpenedExternally.at(-1) === `gitlab-tabs-2://open?url=${encodeURIComponent('https://gitlab.com/grp/proj/-/merge_requests/1')}`, s.testOpenedExternally.at(-1));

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
    // Signed out, Jira sends the pinned For you page through its sign-in pages and back.
    await action('home', null, 500);
    s = await inPage('/jira/for-you', `location.href = '/login.jsp'`, 2000);
    check('signed out: Jira’s sign-in redirect stays in the pinned tab, no new tab', tabAt(s, '/login')?.pinned && active(s) === '/login' && order(s).length === 5, order(s));
    s = await inPage('/login', `location.href = '/jira/for-you'`, 2000);
    check('after signing in, the pinned tab is back on For you', !!tabAt(s, '/jira/for-you')?.pinned && active(s) === '/jira/for-you' && order(s).length === 5, order(s));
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

    let r = await secondInstance('jira-tabs-2://ABC-1');
    check('a jira-tabs-2:// link for an open issue switches to it', r.state.tabs.length === 5 && active(r.state) === '/browse/ABC-1', order(r.state));
    r = await secondInstance(`jira-tabs-2://open?url=${encodeURIComponent(JIRA + '/browse/ABC-6')}`);
    check('a jira-tabs-2://open?url= link for a new issue opens a tab', active(r.state) === '/browse/ABC-6' && r.state.tabs.length === 6, order(r.state));
    r = await secondInstance(`${JIRA}/browse/ABC-2`);
    check('a Jira https link from another app reuses the open tab', r.state.tabs.length === 6 && active(r.state) === '/browse/ABC-2', order(r.state));
    r = await secondInstance(`jira-tabs-2://open?url=${encodeURIComponent('https://evil.example/login')}`);
    check('a jira-tabs-2:// link to another website is ignored', r.state.tabs.length === 6, order(r.state));
    r = await secondInstance('jira-tabs-2://OLD-1');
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

  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

// ---------- Jira Tabs, version 2: light issue tabs ----------

const LIGHT_URL = 'jira-tabs-light://app/index.html';
const lightTarget = async () => (await targets()).find((t) => t.url === LIGHT_URL);
const inLight = async (expr, wait = 0) => {
  const t = await lightTarget();
  if (!t) throw new Error('no light view');
  const v = await evalIn(t.targetId, expr);
  if (wait) await sleep(wait);
  return v;
};
const jiraPages = async () => (await targets()).filter((t) => t.url.startsWith(JIRA));

async function jiraLightSuite() {
  log('\n== Jira Tabs v2 (light issue tabs)');
  SITE = JIRA;
  const userData = mkdtempSync(path.join(work, 'light-user-'));
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: JIRA, pinned: [`${JIRA}/jira/for-you`] }));
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'jira' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_TEST_PARTNER: '1' };
  launch();
  try {
    await connect();
    const suiteHits = hits.length;
    let s = await action('go', 'abc-1', 2000);
    await parkMouse();
    let tab = s.tabs.find((t) => t.id === s.activeId);
    check('an issue key opens a light tab, named from Jira’s data', tab.light && tab.title === '[ABC-1] Summary of ABC-1' && active(s) === '/browse/ABC-1', tab);
    check('the light view shows the issue', (await inLight('document.querySelector("h1").textContent')) === 'Summary of ABC-1');
    const issueCall = apiCalls.find((c) => c.path === '/rest/api/3/issue/ABC-1');
    check('its full Jira page loads out of sight, after its data; the tab stays light',
      !!(await pageFor('/browse/ABC-1')) && tab.light && issueCall && firstHit('test.atlassian.net/browse/ABC-1', suiteHits) > issueCall.at, (await jiraPages()).map((t) => t.url));
    check('Jira’s API is asked with your Jira sign-in (no token)', !!issueCall?.signedIn, issueCall);
    check('Jira’s HTML is cleaned: no scripts or event handlers',
      (await inLight('[!window.pwned, !document.querySelector("#view script"), !document.querySelector("#evil")?.hasAttribute("onerror")].every(Boolean)')));
    check('images from the Jira site load with your sign-in', (await inLight('new Promise((r) => { const i = document.querySelector("#inline"); i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth), i.onerror = () => r(0)); })')) === 1);

    // Image preview.
    const tabsBeforePreview = (await state()).tabs.length;
    await inLight('document.querySelector("#inline").click()', 500);
    let pv = await previewState();
    check('clicking an image in the description previews it, loaded with your sign-in', pv.open && pv.src === 'site-media://site/secure/attachment/1/pic.png' && pv.loaded && pv.count === '1 / 2' && pv.name === 'pic', pv);
    await key('ArrowRight');
    pv = await previewState();
    const pvShot = await send('Page.captureScreenshot', { format: 'png' }, await attach((await lightTarget()).targetId));
    writeFileSync(path.join(work, 'preview.png'), Buffer.from(pvShot.data, 'base64'));
    check('→ shows the next image: the attachment, full size', pv.open && pv.src === 'site-media://site/rest/api/3/attachment/content/1' && pv.loaded && pv.count === '2 / 2' && pv.name === 'pic.png', pv);
    await key('Escape');
    pv = await previewState();
    check('Esc closes it; no tab was opened', !pv.open && (await state()).tabs.length === tabsBeforePreview, pv);
    await inLight('document.querySelector(".rows a[data-preview]").click()', 500);
    pv = await previewState();
    check('clicking an image attachment previews it instead of opening it', pv.open && pv.count === '2 / 2' && pv.loaded && (await state()).tabs.length === tabsBeforePreview, pv);
    await inLight('document.querySelector("#preview [data-pv=close]").click()', 300);
    check('the close button closes it', !(await previewState()).open);
    check('subtask and linked-issue rows show their assignees (or Unassigned)',
      (await inLight('[...document.querySelectorAll(".rows .row-person")].map((e) => e.title).join("|")')) === 'Assignee: Alan Turing|Unassigned|Assignee: Grace Hopper',
      await inLight('[...document.querySelectorAll(".rows .row")].map((e) => e.textContent.replace(/\\s+/g, " ").trim())'));
    const searches = apiCalls.filter((c) => c.path === '/rest/api/3/search/jql');
    check('the assignees come from one search for subtasks and one for linked issues, signed in', searches.length === 2 && searches.every((c) => c.signedIn), searches);
    const RELEASES = '[...document.querySelectorAll(".toolbar .release")].map((e) => e.textContent.trim() + " " + e.title).join("|")';
    check('the fix version and the team’s own Release Version field show as release labels by the status',
      /^2\.4\.1 Fix version: 2\.4\.1, release date .*2026\|AWS-RT97 Release Version: AWS-RT97$/.test(await inLight(RELEASES)), await inLight(RELEASES));
    const sf = await sideFields();
    check('… and in the side panel, each under its own name', sf['Fix versions'] === '2.4.1' && sf['Release Version'] === 'AWS-RT97' && !('Release notes' in sf), sf);
    const fieldCalls = apiCalls.filter((c) => c.path === '/rest/api/3/field');
    check('… found from Jira’s field list, asked once with your sign-in; only the release field is asked for',
      fieldCalls.length === 1 && fieldCalls[0].signedIn && /customfield_11328/.test(issueCall?.query || '') && !/customfield_11400/.test(issueCall?.query || ''), [fieldCalls, issueCall?.query]);
    const DEV_ROWS = '[...document.querySelectorAll(".dev-rows li")].map((li) => [...li.querySelectorAll(".row-branch, .row-key, .row-sum, .lozenge")].map((e) => e.textContent.trim()).join(" ")).join("|")';
    check('the branches and merge requests from Jira’s development panel are listed',
      (await inLight('[...document.querySelectorAll(".issue-main h2")].map((h) => h.textContent.replace(/\\s+/g, " ").trim()).join("|")')) === 'Description|Subtasks 2|Linked issues 1|Branches 1|Merge requests 1|Attachments 1|Comments 2' &&
      (await inLight(DEV_ROWS)) === 'feature/ABC-1-light proj|!6 MR 6 title Open',
      [await inLight('[...document.querySelectorAll(".issue-main h2")].map((h) => h.textContent.replace(/\\s+/g, " ").trim()).join("|")'), await inLight(DEV_ROWS)]);
    const devCalls = apiCalls.filter((c) => c.path.startsWith('/rest/dev-status/'));
    check('… asked with your Jira sign-in', devCalls.length === 3 && devCalls.every((c) => c.signedIn), devCalls);
    check('a branch link goes to its page', (await inLight('document.querySelector(".dev-rows a").href')) === `${GITLAB}/grp/proj/-/tree/feature/ABC-1-light`);
    const COMMENTS = '[...document.querySelectorAll(".comment .rich")].map((e) => e.textContent.trim()).join("|")';
    const formFirst = '(() => { const c = document.querySelector(".comments"); return c.querySelector(".comment-form").compareDocumentPosition(c.querySelector(".comment")) === Node.DOCUMENT_POSITION_FOLLOWING; })()';
    check('comments show newest first, with the comment box above them', (await inLight(COMMENTS)) === 'Second comment|First comment' && (await inLight(formFirst)), await inLight(COMMENTS));
    await inLight('document.querySelector("[data-action=comment-order]").click()', 300);
    check('… or oldest first, with the box below them, at a click', (await inLight(COMMENTS)) === 'First comment|Second comment' && !(await inLight(formFirst)) && /Oldest first/.test(await inLight('document.querySelector("[data-action=comment-order]").textContent')), await inLight(COMMENTS));
    await sleep(600);
    check('… and that choice is saved', JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).commentOrder === 'oldest');
    await inLight('document.querySelector("[data-action=comment-order]").click()', 300);
    const lightShot = await send('Page.captureScreenshot', { format: 'png' }, await attach((await lightTarget()).targetId));
    writeFileSync(path.join(work, 'light-view.png'), Buffer.from(lightShot.data, 'base64'));

    s = await (async () => { await inLight('document.querySelector(\'#view a[href$="/browse/ABC-3"]\').click()', 1500); return state(); })();
    check('an issue link in the light view opens a new light tab; the first stays', active(s) === '/browse/ABC-3' && !!tabAt(s, '/browse/ABC-1')?.light && s.tabs.find((t) => t.id === s.activeId).light, order(s));
    s = await (async () => { await inLight('document.querySelector(\'.rows a[href$="/browse/ABC-4"]\').click()', 1500); return state(); })();
    check('a linked issue opens a light tab too', active(s) === '/browse/ABC-4' && s.tabs.length === 4, order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 300);
    check('switching back to a light tab shows it straight away', (await inLight('document.querySelector("h1").textContent')) === 'Summary of ABC-1');
    s = await (async () => { await inLight('document.querySelector(\'#view a[href$="/browse/ABC-3"]\').click()', 800); return state(); })();
    check('a link to an issue that has a light tab switches to it', active(s) === '/browse/ABC-3' && s.tabs.length === 4, order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 300);
    s = await (async () => { await inLight('document.querySelector(\'#view a[href$="/boards/1"]\').click()', 1500); return state(); })();
    check('other Jira pages open in a new full tab', active(s) === '/jira/software/projects/ABC/boards/1' && !s.tabs.find((t) => t.id === s.activeId).light && !!(await pageFor('/jira/software/projects/ABC/boards/1')), order(s));
    await action('activate', tabAt(s, '/browse/ABC-1').id, 300);
    s = await (async () => { await inLight('document.querySelector(\'#view a[href="https://example.com/docs"]\').click()', 800); return state(); })();
    check('other websites open in the browser', s.testOpenedExternally.at(-1) === 'https://example.com/docs', s.testOpenedExternally);

    // Changing status and commenting.
    await inLight('(() => { const s = document.querySelector("select[data-action=transition]"); s.value = "21"; s.dispatchEvent(new Event("change", { bubbles: true })); })()', 1500);
    const tr = apiCalls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue/ABC-1/transitions');
    check('changing the status asks Jira, signed in, with the XSRF header, from the site', tr?.signedIn && tr.xsrf === 'no-check' && tr.origin === JIRA && JSON.parse(tr.body).transition.id === '21', tr);
    const toastNow = await inLight('[...document.querySelectorAll(".show")].map((e) => e.className + ": " + e.textContent).join(" / ")');
    check('… and Jira accepts it: no error shown', /ABC-1: Start/.test(toastNow) && !/is-error/.test(toastNow), toastNow);
    await inLight('(() => { const f = document.querySelector("form[data-action=comment]"); f.comment.value = "Hello\\n\\nSecond paragraph"; f.comment.dispatchEvent(new Event("input", { bubbles: true })); f.requestSubmit(); })()', 1500);
    const cm = apiCalls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue/ABC-1/comment');
    const adf = cm && JSON.parse(cm.body).body;
    check('a comment is sent to Jira as two paragraphs', cm?.signedIn && cm.xsrf === 'no-check' && adf?.content?.length === 2 && adf.content[0].content[0].text === 'Hello', cm);
    check('the comment box is emptied afterwards', (await inLight('document.querySelector("textarea[name=comment]").value')) === '');

    // From a Jira page.
    await action('activate', s.tabs[0].id, 500);
    const hitsBefore = hits.length; // the Jira suite may have loaded ABC-7 as a page already
    await hover('/jira/for-you', '#to7', 1200);
    const pageLoads = (p) => hits.slice(hitsBefore).filter((h) => h === `test.atlassian.net${p}`).length;
    s = await state();
    check('pointing at an issue link fetches its data and loads its full Jira page out of sight',
      apiCalls.some((c) => c.path === '/rest/api/3/issue/ABC-7') && pageLoads('/browse/ABC-7') === 1 && !!(await pageFor('/browse/ABC-7')) && !tabAt(s, '/browse/ABC-7'), hits.slice(hitsBefore));
    s = await click('/jira/for-you', '#to7', 0, 800);
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('clicking an issue link in a Jira page opens a light tab, already named', tab.light && tab.title === '[ABC-7] Summary of ABC-7' && active(s) === '/browse/ABC-7', tab);
    check('… and Back is available in it, to the tab it came from', s.canGoBack && !s.canGoForward, s);
    s = await action('back', null, 800);
    check('Back in a tab opened from a link goes to the tab it came from, and keeps it', active(s) === '/jira/for-you' && !!tabAt(s, '/browse/ABC-7') && s.canGoForward, order(s));
    s = await action('forward', null, 800);
    check('Forward then goes to it again', active(s) === '/browse/ABC-7' && s.canGoBack, order(s));
    const mouseButton = async (target, button) => {
      const ses = await attach(target.targetId);
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }, ses);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 200, y: 200, button, clickCount: 1 }, ses);
      await sleep(800);
      return state();
    };
    s = await mouseButton(await lightTarget(), 'back');
    check('the mouse’s back button goes back, from a light tab', active(s) === '/jira/for-you', order(s));
    s = await mouseButton(await pageFor('/jira/for-you'), 'forward');
    check('… and its forward button goes forward, from a Jira page', active(s) === '/browse/ABC-7', order(s));
    // Swipe gestures: Logitech's Logi Options+ sends the back and forward buttons this way.
    s = await action('test-swipe', 'up', 800);
    check('a swipe up or down does nothing', active(s) === '/browse/ABC-7', order(s));
    s = await action('test-swipe', 'left', 800);
    check('a left swipe goes back', active(s) === '/jira/for-you', order(s));
    s = await action('test-swipe', 'right', 800);
    check('… and a right swipe goes forward', active(s) === '/browse/ABC-7', order(s));
    if (process.platform === 'darwin') {
      // In a text field macOS turns ⌘← into an editing command; synthetic key events have to name it.
      const cmdArrow = async (target, k, commands = []) => {
        const ses = await attach(target.targetId);
        await send('Emulation.setFocusEmulationEnabled', { enabled: true }, ses);
        const code = k === 'ArrowLeft' ? 37 : 39;
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code, modifiers: 4, commands }, ses);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, modifiers: 4 }, ses);
        await sleep(800);
        return state();
      };
      await inLight('document.activeElement?.blur()');
      s = await cmdArrow(await lightTarget(), 'ArrowLeft');
      check('⌘← goes back', active(s) === '/jira/for-you', order(s));
      s = await cmdArrow(await pageFor('/jira/for-you'), 'ArrowRight');
      check('⌘→ goes forward', active(s) === '/browse/ABC-7', order(s));
      await inLight('(() => { const a = document.querySelector("textarea[name=comment]"); a.focus(); a.value = "abc"; a.setSelectionRange(3, 3); })()');
      s = await cmdArrow(await lightTarget(), 'ArrowLeft', ['moveToBeginningOfLine']);
      check('… but not while typing: there ⌘← moves to the start of the line', active(s) === '/browse/ABC-7' && (await inLight('document.querySelector("textarea[name=comment]").selectionStart')) === 0, order(s));
      await inLight('(() => { const a = document.querySelector("textarea[name=comment]"); a.value = ""; a.dispatchEvent(new Event("input", { bubbles: true })); a.blur(); })()');
    }

    // Full Jira and back.
    await inLight('document.querySelector("[data-action=full]").click()', 1500);
    s = await state();
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('Open full Jira turns the tab into the real Jira page', !tab.light && active(s) === '/browse/ABC-7' && !!(await pageFor('/browse/ABC-7')) && s.tabs.length === 6, order(s));
    check('… the page loaded when you pointed at the link, not loaded again', pageLoads('/browse/ABC-7') === 1 && !tab.loading && /ABC-7/.test(tab.title), { loads: pageLoads('/browse/ABC-7'), tab });
    s = await action('test-toggle-light', null, 1500);
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('⇧⌘J turns it back into a light tab and closes the page', tab.light && !(await pageFor('/browse/ABC-7')) && (await inLight('document.querySelector("h1").textContent')) === 'Summary of ABC-7', order(s));

    // Pointing at "Open full Jira" loads the page too.
    await inLight('document.querySelector("button[data-action=full]").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))', 1200);
    s = await state();
    check('pointing at Open full Jira loads the page out of sight; the tab stays light',
      pageLoads('/browse/ABC-7') === 2 && !!(await pageFor('/browse/ABC-7')) && s.tabs.find((t) => t.id === s.activeId).light, { loads: pageLoads('/browse/ABC-7') });
    await inLight('document.querySelector("button[data-action=full]").click()', 800);
    s = await state();
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('… and clicking it shows that page at once', !tab.light && pageLoads('/browse/ABC-7') === 2 && !tab.loading, { loads: pageLoads('/browse/ABC-7'), tab });
    s = await action('test-toggle-light', null, 1500);

    // Pointing at an issue link in the light view (a subtask of ABC-1).
    const t7id = s.activeId;
    await action('activate', tabAt(s, '/browse/ABC-1').id, 500);
    await inLight('document.querySelector(\'.rows a[href$="/browse/ABC-11"]\').dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))', 1200);
    s = await state();
    check('pointing at an issue link in the light view loads that issue’s page too', !!(await pageFor('/browse/ABC-11')) && !tabAt(s, '/browse/ABC-11'), (await jiraPages()).map((t) => t.url));
    await action('activate', t7id, 300);
    await sleep(4500); // pages loaded ahead are dropped when not used (after 4 s in tests)
    check('pages loaded ahead and not used are thrown away, and so is the page of the light tab you left',
      !(await pageFor('/browse/ABC-11')) && !(await pageFor('/browse/ABC-1')), (await jiraPages()).map((t) => t.url));
    check('the light tab you’re on keeps its full page loaded', !!(await pageFor('/browse/ABC-7')), (await jiraPages()).map((t) => t.url));
    s = await state();

    const lightCount = s.tabs.filter((t) => t.light).length;
    check(`${lightCount} light tabs, one light view: Jira pages loaded are only For you, the board and the light tab you’re on`,
      lightCount >= 4 && (await targets()).filter((t) => t.url === LIGHT_URL).length === 1 && (await jiraPages()).map((t) => rel(t.url)).sort().join() === '/browse/ABC-7,/jira/for-you,/jira/software/projects/ABC/boards/1', (await jiraPages()).map((t) => t.url));

    // Sleeping tabs (main): full pages you haven't looked at go to sleep; light tabs have no page
    // of their own and stay as they are.
    if ((await ui('Object.keys(state.tabs[0])')).includes('asleep')) {
      const onTab = s.activeId;
      s = await action('test-sleep-after', 0.05, 4500);
      const board = tabAt(s, '/jira/software/projects/ABC/boards/1');
      check('an unused full page goes to sleep; light tabs don’t (they have no page)',
        board?.asleep && !(await pageFor('/jira/software/projects/ABC/boards/1')) && s.tabs.filter((t) => t.light).length === lightCount && s.tabs.filter((t) => t.light).every((t) => !t.asleep),
        s.tabs.map((t) => [rel(t.url), t.light ? 'light' : t.asleep ? 'asleep' : 'awake']));
      await action('test-sleep-after', 0, 300);
      s = await action('activate', board.id, 1500);
      check('opening the sleeping page wakes it', !s.tabs.find((t) => t.id === board.id).asleep && !!(await pageFor('/jira/software/projects/ABC/boards/1')));
      s = await action('activate', onTab, 800);
    }

    // Signed out, and a missing issue.
    await action('go', 'abc-401', 1500);
    check('signed out: the light view says so and offers full Jira', /Sign in to Jira/.test(await inLight('document.querySelector("h1").textContent')));
    await action('go', 'abc-404', 1500);
    check('a missing issue: Jira’s message is shown', /does not exist/.test(await inLight('document.body.textContent')));

    // Jira's newer /jira/browse/ABC-8 addresses, and board cards (?selectedIssue=) in a new tab.
    const lightFor = (st, key) => st.tabs.filter((t) => t.light && new RegExp(`/browse/${key}$`).test(t.url));
    s = await state();
    const home = s.tabs[0].id;
    const openedFrom = (await state()).activeId;
    await action('activate', home, 1500);
    s = await click('/jira/for-you', '#jb8', 0, 1200);
    check('a plain click on a /jira/browse/ABC-8 link opens it in its own light tab', lightFor(s, 'ABC-8').length === 1 && s.activeId === lightFor(s, 'ABC-8')[0].id, order(s));
    const count8 = s.tabs.length;
    await action('activate', home, 500);
    s = await click('/jira/for-you', '#to8', 0, 1200);
    check('… the same tab as the /browse/ABC-8 link, with no duplicate', lightFor(s, 'ABC-8').length === 1 && s.tabs.length === count8 && s.activeId === lightFor(s, 'ABC-8')[0].id, order(s));
    await action('close', lightFor(s, 'ABC-8')[0].id, 500);
    await action('activate', home, 500);
    const countBefore = (await state()).tabs.length;
    s = await click('/jira/for-you', '#jb8', 4, 1200);
    check('⌘-clicking a /jira/browse/ABC-8 link opens a light tab for ABC-8', lightFor(s, 'ABC-8').length === 1 && s.tabs.length === countBefore + 1, order(s));
    await action('close', lightFor(s, 'ABC-8')[0].id, 500);
    await action('activate', home, 500);
    s = await click('/jira/for-you', '#cboard', 0, 1500);
    const boardPath = '/jira/software/c/projects/ABC/boards/1';
    const boardTab = tabAt(s, boardPath);
    const countOnBoard = s.tabs.length;
    s = await click(boardPath, '#sel9', 4, 1200);
    check('⌘-clicking a board card link opens a light tab for the issue', !!boardTab && lightFor(s, 'ABC-9').length === 1 && s.tabs.length === countOnBoard + 1, order(s));
    await action('close', lightFor(s, 'ABC-9')[0].id, 500);
    await action('activate', boardTab.id, 500);
    s = await click(boardPath, '#sel9', 0, 1200);
    check('a plain click on a board card link keeps the board tab on the board, with no new tab',
      s.tabs.length === countOnBoard && active(s).startsWith(`${boardPath}?selectedIssue=ABC-9`) && s.activeId === boardTab.id && lightFor(s, 'ABC-9').length === 0, order(s));
    await action('close', boardTab.id, 500);
    s = await action('activate', openedFrom, 800);
    // Restart.
    const before = order(await state());
    const lightBefore = (await state()).tabs.filter((t) => t.light).map((t) => rel(t.url));
    await sleep(1500);
    await stop();
    signInCookies = false;
    const cookieCallsBefore = apiCalls.length;
    launch();
    await connect();
    await sleep(1500);
    signInCookies = true;
    const signedAfter = apiCalls.slice(cookieCallsBefore).filter((c) => c.path.startsWith('/rest/api'));
    check('after a restart you are still signed in to Jira (the sign-in cookie has no expiry)', signedAfter.length > 0 && signedAfter.every((c) => c.signedIn), signedAfter.map((c) => [c.path, c.signedIn]));
    s = await state();
    check('after a restart, issue tabs come back as light tabs', order(s).join() === before.join() &&
      s.tabs.filter((t) => t.light).map((t) => rel(t.url)).join() === lightBefore.join(), { before, after: order(s) });

    // Turned off: issues open as Jira pages again.
    await action('activate', s.tabs[0].id, 300);
    await action('test-light', false, 300);
    s = await action('go', 'abc-9', 1500);
    check('with the light view turned off, an issue opens as a Jira page', !s.tabs.find((t) => t.id === s.activeId).light && !!(await pageFor('/browse/ABC-9')), order(s));
    check('the setting is saved', JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).lightIssues === false);

    // Started by a link, as Finicky does when the app isn't running. The link arrives before the
    // tab strip has loaded; this used to spin forever.
    await sleep(1500);
    await stop();
    launch(['jira-tabs-2://ABC-21']);
    await connect();
    s = await state();
    check('started by a link, the app opens it instead of hanging', active(s) === '/browse/ABC-21' && !!tabAt(s, '/browse/ABC-9'), order(s));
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
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: GITLAB, pinned: [], lightIssues: false }));
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'gitlab' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_TEST_PARTNER: '1' };
  launch();
  try {
    await connect();
    let s = await state();
    check('starts on the GitLab home page, with GitLab wording', order(s).join() === '/' && s.profile.productName === 'GitLab Tabs 2' && (await ui('document.title')) === 'GitLab Tabs 2', { order: order(s), profile: s.profile });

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
    check('a Jira link goes to Jira Tabs when it is installed', s.testOpenedExternally.at(-1) === `jira-tabs-2://open?url=${encodeURIComponent(JIRA + '/browse/ABC-1')}`, s.testOpenedExternally);
    s = await click('/grp/proj/-/merge_requests/1/diffs', '#ext');
    check('a link to another website opens in the browser', s.testOpenedExternally.at(-1) === 'https://example.com/docs', s.testOpenedExternally);

    await action('activate', s.tabs[2].id, 500);
    let r = await secondInstance('gitlab-tabs-2://grp/proj!1');
    check('a gitlab-tabs-2://group/project!1 link switches to the open merge request', r.state.tabs.length === 3 && active(r.state) === '/grp/proj/-/merge_requests/1/diffs', order(r.state));
    r = await secondInstance(`gitlab-tabs-2://open?url=${encodeURIComponent(GITLAB + '/grp/proj/-/issues/9')}`);
    check('a gitlab-tabs-2://open?url= link opens a new tab', active(r.state) === '/grp/proj/-/issues/9' && r.state.tabs.length === 4, order(r.state));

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

    // ⌘N (Home): the pinned tab when there is one; with nothing pinned, the home page in a tab of its own.
    s = await state();
    const pinnedTab = s.tabs.find((x) => x.pinned);
    if (pinnedTab) {
      s = await action('home', null, 800);
      check('Home goes to the pinned tab', s.activeId === pinnedTab.id, order(s));
      await action('pin', { id: pinnedTab.id, on: false }, 500);
    }
    s = await state();
    const homeTabs = s.tabs.filter((t) => rel(t.url) === '/').length;
    await action('activate', tabAt(s, gOn).id, 300);
    s = await action('home', null, 1500);
    check('Home with nothing pinned shows the home page without replacing the page you were on',
      active(s) === '/' && !!tabAt(s, gOn) && s.tabs.filter((t) => rel(t.url) === '/').length === Math.max(1, homeTabs), order(s));
    const tabCount = s.tabs.length;
    await action('activate', tabAt(s, gOn).id, 300);
    s = await action('home', null, 1000);
    check('… and again switches to that tab instead of opening another', active(s) === '/' && s.tabs.length === tabCount, order(s));
  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

// ---------- GitLab Tabs 2: light issues and merge requests ----------

const selectStatus = (id) => inLight(`(() => { const s = document.querySelector("select[data-action=transition]"); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`, 1500);
const statusOptions = () => inLight('[...document.querySelectorAll("select[data-action=transition] option")].map((o) => o.textContent.trim())');
const toastNow = () => inLight('[...document.querySelectorAll(".toast.show")].map((e) => e.className + ": " + e.textContent).join(" / ")');
// Each row: its relation, type, key, title, status and assignee.
const ROWS = '[...document.querySelectorAll(".rows li")].map((li) => [li.querySelector(".rel")?.textContent, li.querySelector(".ticon title")?.textContent, ...[".row-key", ".row-sum", ".lozenge", ".row-person-name"].map((c) => li.querySelector(c)?.textContent)].filter(Boolean).join(" ")).join("|")';
const sideFields = () => inLight('Object.fromEntries([...document.querySelectorAll(".fields dt")].map((dt) => [dt.textContent.trim(), dt.nextElementSibling.textContent.replace(/\\s+/g, " ").trim()]))');

async function gitlabLightSuite() {
  log('\n== GitLab Tabs 2 (light issues and merge requests)');
  SITE = GITLAB;
  const userData = mkdtempSync(path.join(work, 'gitlab-light-user-'));
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ site: GITLAB, pinned: [] }));
  env = { ...process.env, ...(packagedBin ? {} : { APP_PROFILE: 'gitlab' }), TABS_USER_DATA: userData, TABS_TEST: '1', TABS_TEST_PARTNER: '1' };
  launch();
  try {
    await connect();
    const callsBefore = glCalls.length;
    const suiteHits = hits.length;
    let s = await action('go', 'grp/proj#5', 2500);
    await parkMouse();
    let tab = s.tabs.find((t) => t.id === s.activeId);
    check('grp/proj#5 opens a light tab, named from GitLab’s data', tab.light && tab.title === 'Issue 5 title (#5)' && active(s) === '/grp/proj/-/issues/5', tab);
    check('the light view shows the issue, in GitLab’s words',
      (await inLight('document.querySelector("h1").textContent')) === 'Issue 5 title' &&
      (await inLight('document.querySelector("button[data-action=full]").textContent.trim()')) === 'Open full GitLab' &&
      (await inLight('[...document.querySelectorAll(".crumb")].map((c) => c.innerText.trim()).join(" / ")')) === 'grp/proj / grp&3 / #5',
      await inLight('[...document.querySelectorAll(".crumb")].map((c) => c.innerText.trim()).join(" / ")'));
    const reads = glCalls.slice(callsBefore).filter((c) => c.path === '/api/graphql');
    check('its full GitLab page loads out of sight, after its data; the tab stays light',
      !!(await pageFor('/grp/proj/-/issues/5')) && tab.light && reads.length > 0 && firstHit('gitlab.test/grp/proj/-/issues/5', suiteHits) > reads[0].at, (await targets()).map((t) => t.url));
    check('GitLab’s GraphQL API is read with your GitLab sign-in (no token), GET only', reads.length > 0 && reads.every((c) => c.signedIn && !c.token && c.method === 'GET'), reads.map((c) => [c.method, c.signedIn]));
    check('GitLab’s HTML is cleaned: no scripts or event handlers',
      (await inLight('[!window.pwned, !document.querySelector("#view script"), !document.querySelector("#evil")?.hasAttribute("onerror")].every(Boolean)')));
    check('images in the description (lazy-loaded by GitLab) load with your sign-in', (await inLight('new Promise((r) => { const i = document.querySelector("#inline"); if (!i) return r(-1); i.complete ? r(i.naturalWidth) : (i.onload = () => r(i.naturalWidth), i.onerror = () => r(0)); })')) === 1);
    const glTabs = (await state()).tabs.length;
    await inLight('document.querySelector("#inline").click()', 500);
    let pv = await previewState();
    check('clicking an image previews it (its upload, with your sign-in) instead of opening the upload', pv.open && pv.src === 'site-media://site/grp/proj/uploads/abc/pic.png' && pv.loaded && pv.count === null && (await state()).tabs.length === glTabs, pv);
    await inLight('document.querySelector("#preview .preview-img").click()', 200);
    check('clicking the image shows it at actual size', await inLight('document.querySelector("#preview").classList.contains("is-zoomed")'));
    await inLight('document.querySelector("#preview [data-pv=open]").click()', 1500);
    s = await state();
    check('Open original opens the upload in a new tab and closes the preview', active(s) === '/grp/proj/uploads/abc/pic.png' && s.tabs.length === glTabs + 1 && !(await previewState()).open, order(s));
    await action('close', s.activeId, 800);
    s = await state();
    check('closing that tab goes back to the issue', active(s) === '/grp/proj/-/issues/5' && s.tabs.find((t) => t.id === s.activeId).light, order(s));
    check('task list boxes show as marks', /☑ done thing/.test(await inLight('document.body.textContent')) && /☐ todo thing/.test(await inLight('document.body.textContent')), await inLight('document.querySelector(".task-list")?.textContent'));
    const f = await sideFields();
    check('the side panel: work item status, assignee, author, labels, milestone, due date', f.Status === 'In dev' && /Ada Lovelace$/.test(f.Assignees) && /Grace Hopper/.test(f.Author) && f.Labels === 'bugsneaky' && f.Milestone === '19.7' && !!f.Due, f);
    check('labels keep GitLab’s colours, and a colour that isn’t one is ignored',
      (await inLight('[...document.querySelectorAll(".chip")].map((c) => c.getAttribute("style") || "-").join("|")')) === 'background:#dc143c;color:#FFFFFF|-',
      await inLight('[...document.querySelectorAll(".chip")].map((c) => c.getAttribute("style") || "-").join("|")'));
    check('child items, linked items and related merge requests are listed, with assignees',
      (await inLight('[...document.querySelectorAll(".issue-main h2")].map((h) => h.textContent.replace(/\\s+/g, " ").trim()).join("|")')) === 'Description|Child items 1|Linked items 1|Related merge requests 1|Comments 2' &&
      (await inLight(ROWS)) === 'Task #8 Task 8 title Closed Unassigned|blocks Issue #2 Issue 2 title Open Grace Hopper|Merge request !6 MR 6 title Draft Alan Turing',
      await inLight(ROWS));
    check('only comments are shown (not GitLab’s activity notes); internal ones are marked',
      (await inLight('[...document.querySelectorAll(".comment")].map((c) => c.textContent.replace(/\\s+/g, " ").trim()).join("|")')).match(/First comment|Internal|Only for members/g)?.join() === 'Internal,Only for members,First comment' &&
      !/assigned to/.test(await inLight('document.querySelector(".comments").textContent')),
      await inLight('[...document.querySelectorAll(".comment")].map((c) => c.textContent.replace(/\\s+/g, " ").trim())'));
    check('the comment box says Markdown', /Markdown/.test(await inLight('document.querySelector(".comment-form").textContent')));
    const glShot = await send('Page.captureScreenshot', { format: 'png' }, await attach((await lightTarget()).targetId));
    writeFileSync(path.join(work, 'gitlab-light-view.png'), Buffer.from(glShot.data, 'base64'));

    // Closing and commenting.
    check('an open issue offers Close issue', (await statusOptions()).join('|') === 'Open|Close issue', await statusOptions());
    await selectStatus('close');
    const put = glCalls.find((c) => c.method === 'PUT' && c.path === '/api/v4/projects/grp%2Fproj/issues/5');
    check('closing asks GitLab with the page’s CSRF token, from the site', put?.signedIn && put.csrf === CSRF && put.origin === GITLAB && JSON.parse(put.body).state_event === 'close', put);
    check('… GitLab accepts it, and the issue shows Closed with Reopen offered', /#5: Close issue/.test(await toastNow()) && !/is-error/.test(await toastNow()) && (await statusOptions()).join('|') === 'Closed|Reopen issue', [await toastNow(), await statusOptions()]);
    await inLight('(() => { const f = document.querySelector("form[data-action=comment]"); f.comment.value = "Hello **world**"; f.comment.dispatchEvent(new Event("input", { bubbles: true })); f.requestSubmit(); })()', 1500);
    const note = glCalls.find((c) => c.method === 'POST' && c.path === '/api/v4/projects/grp%2Fproj/issues/5/notes');
    check('a comment is sent to GitLab as Markdown, with the CSRF token', note?.csrf === CSRF && JSON.parse(note.body).body === 'Hello **world**' && /Comment added/.test(await toastNow()), note);

    // A merge request.
    s = await (async () => { await inLight('document.querySelector(\'.rows a[href$="/merge_requests/6"]\').click()', 2000); return state(); })();
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('a merge request link in the light view opens a light tab for it', tab.light && active(s) === '/grp/proj/-/merge_requests/6' && tab.title === 'MR 6 title (!6)', tab);
    const mf = await sideFields();
    check('the merge request shows its branches, pipeline, approvals, merge status and changes',
      (await inLight('document.querySelector(".subtitle").textContent.replace(/\\s+/g, "")')) === 'feature/light→main' &&
      mf.Pipeline === 'Failed' && /1 more needed/.test(mf.Approvals) && mf.Merge === 'Needs approval' && mf.Changes === '+12 −3 · 2 files · 3 commits' && /Alan Turing/.test(mf.Reviewers), mf);
    check('a draft merge request offers Approve, Mark as ready and Close', (await statusOptions()).join('|') === 'Draft|Approve|Mark as ready|Close merge request', await statusOptions());
    await selectStatus('approve');
    const approve = glCalls.find((c) => c.method === 'POST' && c.path === '/api/v4/projects/grp%2Fproj/merge_requests/6/approve');
    check('approving asks GitLab, with the CSRF token; then Revoke approval is offered', approve?.csrf === CSRF && (await statusOptions()).includes('Revoke approval') && (await sideFields()).Approvals.includes('Approved'), [approve, await statusOptions()]);
    await selectStatus('ready');
    const ready = glCalls.find((c) => c.method === 'POST' && c.path === '/api/graphql');
    check('Mark as ready asks GitLab (mergeRequestSetDraft), with the CSRF token; it shows Open', ready?.csrf === CSRF && JSON.parse(ready.body).variables.draft === false &&
      (await statusOptions()).join('|') === 'Open|Revoke approval|Mark as draft|Close merge request', [ready?.body, await statusOptions()]);
    const mrLoads = () => hits.slice(suiteHits).filter((h) => h === 'gitlab.test/grp/proj/-/merge_requests/6').length;
    check('the merge request’s full page is loaded while you’re on its light tab', mrLoads() === 1 && !!(await pageFor('/grp/proj/-/merge_requests/6')), mrLoads());
    await inLight('document.querySelector("button[data-action=full]").click()', 800);
    s = await state();
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('… so Open full GitLab shows it at once, without loading it again', !tab.light && !tab.loading && mrLoads() === 1, { loads: mrLoads(), tab });
    s = await action('test-toggle-light', null, 1500);
    check('⇧⌘J back to light closes the page and doesn’t load it again straight away', s.tabs.find((t) => t.id === s.activeId).light && !(await pageFor('/grp/proj/-/merge_requests/6')) && mrLoads() === 1, mrLoads());

    // From a GitLab page: pointing at a link loads its data and its page; clicking opens a light tab.
    const home = s.tabs.find((t) => !t.light);
    await action('activate', home.id, 500);
    const hitsBefore = hits.length;
    const glBefore = glCalls.length;
    const loads = (p) => hits.slice(hitsBefore).filter((h) => h === `gitlab.test${p}`).length;
    await hover(rel(home.url), '#issue2', 1200);
    s = await state();
    check('pointing at an issue link fetches its data and loads its page out of sight',
      glCalls.slice(glBefore).some((c) => c.path === '/api/graphql' && JSON.parse(c.variables || '{}').iid === '2') && loads('/grp/proj/-/issues/2') === 1 && !!(await pageFor('/grp/proj/-/issues/2')) && !tabAt(s, '/grp/proj/-/issues/2'), hits.slice(hitsBefore));
    s = await click(rel(home.url), '#issue2', 0, 1000);
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('clicking it opens a light tab, already named', tab.light && tab.title === 'Issue 2 title (#2)' && active(s) === '/grp/proj/-/issues/2', tab);
    await inLight('document.querySelector("button[data-action=full]").click()', 1200);
    s = await state();
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('Open full GitLab shows the page loaded ahead, without loading it again', !tab.light && loads('/grp/proj/-/issues/2') === 1 && !tab.loading && !!(await pageFor('/grp/proj/-/issues/2')), { loads: loads('/grp/proj/-/issues/2'), tab });
    s = await action('test-toggle-light', null, 1500);
    check('⇧⌘J turns it back into a light tab', s.tabs.find((t) => t.id === s.activeId).light && !(await pageFor('/grp/proj/-/issues/2')), order(s));
    await action('activate', home.id, 500);
    s = await click(rel(home.url), '#diffs', 0, 1500);
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('a merge request’s Changes page opens as a full page, not a light tab', !tab.light && active(s) === '/grp/proj/-/merge_requests/1/diffs' && !!(await pageFor('/grp/proj/-/merge_requests/1/diffs')), order(s));
    await action('activate', home.id, 500);
    s = await click(rel(home.url), '#epic', 0, 1500);
    tab = s.tabs.find((t) => t.id === s.activeId);
    check('an epic opens as a full page', !tab.light && active(s) === '/groups/grp/-/epics/3', order(s));

    // Signed out, a missing issue, an older GitLab.
    await action('activate', tabAt(s, '/grp/proj/-/issues/2').id, 500);
    await action('go', 'grp/proj#401', 1500);
    check('signed out: the light view says so and offers full GitLab', (await inLight('document.querySelector("h1").textContent')) === 'Sign in to GitLab');
    await action('go', 'grp/proj#404', 1500);
    check('a missing issue: says so', /grp\/proj#404 doesn’t exist/.test(await inLight('document.body.textContent')), await inLight('document.body.textContent'));
    await action('go', 'grp/old#7', 2000);
    check('an older GitLab without the newer fields still shows the issue (basic data)', (await inLight('document.querySelector("h1").textContent')) === 'Issue 7 title' &&
      (await inLight('document.querySelectorAll(".rows").length')) === 0, await inLight('document.body.textContent.slice(0, 300)'));

    // Links from other apps, and a restart.
    let r = await secondInstance('gitlab-tabs-2://grp/proj!6');
    check('a gitlab-tabs-2:// link to an open merge request switches to its light tab', active(r.state) === '/grp/proj/-/merge_requests/6' && r.state.tabs.find((t) => t.id === r.state.activeId).light, order(r.state));
    const before = order(await state());
    const lightBefore = (await state()).tabs.filter((t) => t.light).map((t) => rel(t.url));
    await sleep(1500);
    await stop();
    signInCookies = false;
    const cookieCallsBefore = glCalls.length;
    launch();
    await connect();
    await sleep(1500);
    signInCookies = true;
    const signedAfter = glCalls.slice(cookieCallsBefore).filter((c) => c.path.startsWith('/api/'));
    check('after a restart you are still signed in to GitLab (_gitlab_session has no expiry)', signedAfter.length > 0 && signedAfter.every((c) => c.signedIn), signedAfter.map((c) => [c.path, c.signedIn]));
    s = await state();
    check('after a restart, light tabs come back as light tabs', order(s).join() === before.join() && s.tabs.filter((t) => t.light).map((t) => rel(t.url)).join() === lightBefore.join(), { before, after: order(s) });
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
    s = await action('set-site', new URL(JIRA).host, 3000);
    check('after you enter your site it opens with For you pinned', order(s).join() === '/jira/for-you*' && active(s) === '/jira/for-you' && !s.setup, order(s));
    const saved = JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    check('the site and pin are saved', saved.site === JIRA && saved.pinned?.[0] === `${JIRA}/jira/for-you`, saved);
  } finally {
    await stop();
    rmSync(userData, { recursive: true, force: true });
  }
}

const killer = setTimeout(() => { log('TIMEOUT'); appProc?.kill(); process.exit(2); }, 900_000);
try {
  if (which === 'all' || which === 'first') await firstLaunchSuite();
  if (which === 'all' || which === 'jira') await jiraSuite();
  if (which === 'all' || which === 'light') await jiraLightSuite();
  if (which === 'all' || which === 'gitlab') await gitlabSuite();
  if (which === 'all' || which === 'gitlab' || which === 'gitlab-light') await gitlabLightSuite();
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
  // TABS_TEST_KEEP=1 keeps them after a run that passed too.
  if (failures || process.env.TABS_TEST_KEEP) log(`Screenshots and app output kept in ${work}`);
  else rmSync(work, { recursive: true, force: true });
  process.exit(failures ? 1 : 0);
}
