'use strict';
/* Smoke test: boots server on a temp data file + random port, exercises the
 * full flow via HTTP, exits non-zero on any failure. Run: npm test */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3100 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const dataFile = path.join(os.tmpdir(), `kj-smoke-${Date.now()}.json`);
const backupDir = path.join(os.tmpdir(), `kj-smoke-backups-${Date.now()}`);
// Pre-existing backup from "before an update": must never be overwritten.
fs.mkdirSync(backupDir, { recursive: true });
const sentinelName = 'data-2000-01-01-000000.json';
const sentinelBody = JSON.stringify({ sentinel: 'old-backup-do-not-touch' });
fs.writeFileSync(path.join(backupDir, sentinelName), sentinelBody);
const TINY_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwEf/9k=';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (extra ? ' :: ' + extra : '')); }
}
async function req(method, p, body, token) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: dataFile, BACKUP_DIR: backupDir, BACKUP_INTERVAL_MS: '1000', BACKUP_KEEP: '50', ADMIN_USER: 'admin', ADMIN_PASS: 'test-admin-pass' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    for (let i = 0; i < 50; i++) {
      try { const h = await req('GET', '/health'); if (h.status === 200) break; } catch {}
      await sleep(200);
    }

    console.log('== pages ==');
    check('GET /health', (await req('GET', '/health')).json?.ok === true);
    const home = await req('GET', '/');
    check('GET / serves app', home.status === 200 && home.text.includes('No Fake, Only Real Love'));
    check('GET /logo.webp', (await fetch(BASE + '/logo.webp')).status === 200);
    check('GET /manifest.webmanifest', (await req('GET', '/manifest.webmanifest')).status === 200);
    check('GET /admin serves app shell', (await req('GET', '/admin')).text.includes('Kujilimasthu'));
    for (const p of ['/terms', '/privacy', '/refund', '/grievance']) {
      const r = await req('GET', p);
      check('GET ' + p, r.status === 200 && r.text.includes('support@kujilimasthu.com'));
    }

    console.log('== registration gates ==');
    const under = await req('POST', '/api/register', { name: 'Kid', email: 'kid@test.in', password: 'password123', age: 17, confirm18: true, acceptTerms: true });
    check('under-18 rejected', under.status === 400, under.text);
    const noTerms = await req('POST', '/api/register', { name: 'A', email: 'a@test.in', password: 'password123', age: 25, confirm18: true, acceptTerms: false });
    check('no terms acceptance rejected', noTerms.status === 400, noTerms.text);

    const mk = (name, email, gender, seeking, age) => req('POST', '/api/register', {
      name, email, password: 'password123', age, gender, seeking, city: 'Chennai',
      bio: 'Hello', interests: ['Music'], confirm18: true, acceptTerms: true
    });
    const a = await mk('Anitha', 'anitha@test.in', 'woman', 'man', 26);
    const b = await mk('Arun', 'arun@test.in', 'man', 'woman', 28);
    check('register A', a.status === 201 && !!a.json.token, a.text);
    check('register B', b.status === 201 && !!b.json.token, b.text);
    const dup = await mk('Anitha2', 'anitha@test.in', 'woman', 'man', 26);
    check('duplicate email rejected', dup.status === 409, dup.text);
    const badLogin = await req('POST', '/api/login', { email: 'anitha@test.in', password: 'wrong-password' });
    check('wrong password rejected', badLogin.status === 401);
    const login = await req('POST', '/api/login', { email: 'anitha@test.in', password: 'password123' });
    check('login works', login.status === 200 && !!login.json.token);

    console.log('== verification gate ==');
    const deckBefore = await req('GET', '/api/deck', null, a.json.token);
    check('unverified cannot see deck', deckBefore.status === 403, deckBefore.text);
    const swipeBefore = await req('POST', '/api/swipe', { toId: b.json.user.id, action: 'like' }, a.json.token);
    check('unverified cannot swipe', swipeBefore.status === 403, swipeBefore.text);

    for (const [label, u, photo] of [['A', a, TINY_JPEG], ['B', b, TINY_JPEG + 'A']]) {
      const start = await req('POST', '/api/verification/start', {}, u.json.token);
      check('verification start ' + label + ' gives pose', start.status === 200 && !!start.json.pose, start.text);
      const sub = await req('POST', '/api/verification/submit', { photo, selfie: photo }, u.json.token);
      check('verification submit ' + label + ' -> pending', sub.status === 200 && sub.json.user.verifyStatus === 'pending', sub.text);
    }
    const deckPending = await req('GET', '/api/deck', null, a.json.token);
    check('pending still blocked from deck', deckPending.status === 403);

    console.log('== admin ==');
    const badAdmin = await req('POST', '/api/admin/login', { username: 'admin', password: 'nope' });
    check('wrong admin password rejected', badAdmin.status === 401);
    const noAuthQueue = await req('GET', '/api/admin/queue');
    check('queue requires admin auth', noAuthQueue.status === 401);
    const admin = await req('POST', '/api/admin/login', { username: 'admin', password: 'test-admin-pass' });
    check('admin login', admin.status === 200 && !!admin.json.token, admin.text);
    const at = admin.json.token;
    const queue = await req('GET', '/api/admin/queue', null, at);
    check('queue has 2 pending with photo+selfie+pose',
      queue.json.queue.length === 2 && queue.json.queue.every((x) => x.photo && x.selfie && x.pose), queue.text.slice(0, 200));
    for (const u of [a, b]) {
      const v = await req('POST', '/api/admin/verify', { userId: u.json.user.id, decision: 'approve' }, at);
      check('admin approves ' + u.json.user.name, v.status === 200 && v.json.verifyStatus === 'approved', v.text);
    }
    const queueAfter = await req('GET', '/api/admin/queue', null, at);
    check('queue empty after approval', queueAfter.json.queue.length === 0);

    console.log('== deck / swipe / match / chat ==');
    const deckA = await req('GET', '/api/deck', null, a.json.token);
    check('A deck shows approved B only', deckA.status === 200 && deckA.json.deck.length === 1 && deckA.json.deck[0].name === 'Arun', deckA.text.slice(0, 200));
    check('deck never exposes selfie/email', !('selfie' in deckA.json.deck[0]) && !('email' in deckA.json.deck[0]));
    const chatEarly = await req('POST', '/api/messages/' + b.json.user.id, { text: 'hi' }, a.json.token);
    check('chat blocked before match', chatEarly.status === 403, chatEarly.text);
    const likeA = await req('POST', '/api/swipe', { toId: b.json.user.id, action: 'like' }, a.json.token);
    check('A likes B, no match yet', likeA.status === 200 && likeA.json.matched === false, likeA.text);
    const likesBFree = await req('GET', '/api/likes', null, b.json.token);
    check('who-liked-you is premium-gated (count only)',
      likesBFree.json.count === 1 && likesBFree.json.premiumRequired === true && likesBFree.json.likes.length === 0, likesBFree.text);
    const likeB = await req('POST', '/api/swipe', { toId: a.json.user.id, action: 'super' }, b.json.token);
    check('B super-likes A -> match', likeB.status === 200 && likeB.json.matched === true, likeB.text);
    const matchesA = await req('GET', '/api/matches', null, a.json.token);
    check('A matches list has B', matchesA.json.matches.length === 1 && matchesA.json.matches[0].name === 'Arun');
    const msg = await req('POST', '/api/messages/' + b.json.user.id, { text: 'Vanakkam Arun!' }, a.json.token);
    check('A sends chat message', msg.status === 201, msg.text);
    const inboxB = await req('GET', '/api/messages/' + a.json.user.id, null, b.json.token);
    check('B reads chat message', inboxB.json.messages.length === 1 && inboxB.json.messages[0].text === 'Vanakkam Arun!', inboxB.text);

    console.log('== premium / report / block ==');
    const cfg = await req('GET', '/api/premium/config');
    check('premium config ₹49, razorpay placeholder off',
      cfg.json.amountPaise === 4900 && cfg.json.razorpayConfigured === false, cfg.text);
    check('premium config UPI id/link/qr/support',
      cfg.json.upi?.id === 'chinnuajesh@axl' && cfg.json.upi?.amount === 49 &&
      cfg.json.upi?.payLink === 'upi://pay?pa=chinnuajesh@axl&pn=Kujilimasthu&am=49&cu=INR' &&
      cfg.json.upi?.qr === '/upi-qr.svg' && cfg.json.upi?.supportEmail === 'support@kujilimasthu.com', cfg.text);
    const upiQr = await fetch(BASE + '/upi-qr.svg');
    const upiQrText = await upiQr.text();
    check('GET /upi-qr.svg serves QR svg',
      upiQr.status === 200 && (upiQr.headers.get('content-type') || '').includes('image/svg+xml') &&
      upiQrText.includes('<svg') && upiQrText.includes('UPI QR code'), upiQrText.slice(0, 120));
    check('app page shows UPI payment + screenshot instructions',
      home.text.includes('chinnuajesh@axl') &&
      home.text.includes('upi://pay?pa=chinnuajesh@axl&pn=Kujilimasthu&am=49&cu=INR') &&
      home.text.includes('/upi-qr.svg') && home.text.includes('support@kujilimasthu.com'));
    const premReq = await req('POST', '/api/premium/request', {}, b.json.token);
    check('premium request accepted', premReq.status === 200, premReq.text);
    const premOn = await req('POST', '/api/admin/premium', { userId: b.json.user.id, premium: true }, at);
    check('admin activates premium manually', premOn.status === 200 && premOn.json.premium === true);
    const likesBPrem = await req('GET', '/api/likes', null, b.json.token);
    check('premium sees who liked them', likesBPrem.json.likes.length === 1 && likesBPrem.json.likes[0].name === 'Anitha', likesBPrem.text);
    const rep = await req('POST', '/api/report', { userId: b.json.user.id, reason: 'test report' }, a.json.token);
    check('report works', rep.status === 200);
    const reports = await req('GET', '/api/admin/reports', null, at);
    check('admin sees report', reports.json.reports.length === 1 && reports.json.reports[0].reportedName === 'Arun');
    const blk = await req('POST', '/api/block', { userId: b.json.user.id }, a.json.token);
    check('block works', blk.status === 200);
    const matchesAfterBlock = await req('GET', '/api/matches', null, a.json.token);
    check('blocked match disappears', matchesAfterBlock.json.matches.length === 0);
    const chatAfterBlock = await req('POST', '/api/messages/' + b.json.user.id, { text: 'hi again' }, a.json.token);
    check('chat blocked after block', chatAfterBlock.status === 403);

    console.log('== reject path ==');
    const c = await mk('Fake', 'fake@test.in', 'man', 'woman', 30);
    await req('POST', '/api/verification/start', {}, c.json.token);
    await req('POST', '/api/verification/submit', { photo: TINY_JPEG + 'B', selfie: TINY_JPEG + 'B' }, c.json.token);
    const rej = await req('POST', '/api/admin/verify', { userId: c.json.user.id, decision: 'reject', reason: 'Fake photo.' }, at);
    check('admin rejects fake', rej.status === 200 && rej.json.verifyStatus === 'rejected');
    const meC = await req('GET', '/api/me', null, c.json.token);
    check('rejected member sees reason', meC.json.user.rejectReason === 'Fake photo.');
    const deckB = await req('GET', '/api/deck', null, b.json.token);
    check('rejected profile never appears in deck', !deckB.json.deck.some((u) => u.name === 'Fake'));
    console.log('== password change / forgot reset ==');
    const wrongChange = await req('POST', '/api/password/change', { currentPassword: 'nope-nope', newPassword: 'newpassword123' }, a.json.token);
    check('change password wrong current rejected', wrongChange.status === 401, wrongChange.text);
    const change = await req('POST', '/api/password/change', { currentPassword: 'password123', newPassword: 'newpassword123' }, a.json.token);
    check('change password works', change.status === 200, change.text);
    const oldLogin = await req('POST', '/api/login', { email: 'anitha@test.in', password: 'password123' });
    check('old password no longer works', oldLogin.status === 401);
    const newLogin = await req('POST', '/api/login', { email: 'anitha@test.in', password: 'newpassword123' });
    check('new password works', newLogin.status === 200 && !!newLogin.json.token, newLogin.text);
    const forgotUnknown = await req('POST', '/api/password/forgot', { email: 'nobody@test.in' });
    check('forgot unknown email generic ok', forgotUnknown.status === 200 && forgotUnknown.json.ok === true);
    const forgot = await req('POST', '/api/password/forgot', { email: 'anitha@test.in' });
    check('forgot request generic ok', forgot.status === 200 && forgot.json.ok === true, forgot.text);
    const resetsNoAuth = await req('GET', '/api/admin/password-resets');
    check('reset queue requires admin', resetsNoAuth.status === 401);
    const resets = await req('GET', '/api/admin/password-resets', null, at);
    check('admin sees reset request without code',
      resets.json.resets.some((x) => x.email === 'anitha@test.in' && !x.hasCode && !('code' in x)), resets.text);
    const gen = await req('POST', '/api/admin/password-reset-code', { userId: a.json.user.id }, at);
    check('admin generates 6-digit code', gen.status === 200 && /^\d{6}$/.test(gen.json.code), gen.text);
    const badReset = await req('POST', '/api/password/reset', { email: 'anitha@test.in', code: gen.json.code === '000000' ? '111111' : '000000', newPassword: 'resetpassword123' });
    check('wrong reset code rejected', badReset.status === 400);
    const reset = await req('POST', '/api/password/reset', { email: 'anitha@test.in', code: gen.json.code, newPassword: 'resetpassword123' });
    check('reset with code works', reset.status === 200, reset.text);
    const reuse = await req('POST', '/api/password/reset', { email: 'anitha@test.in', code: gen.json.code, newPassword: 'anotherpassword123' });
    check('reset code one-time only', reuse.status === 400);
    const meAfterReset = await req('GET', '/api/me', null, newLogin.json.token);
    check('reset revokes old sessions', meAfterReset.status === 401);
    const resetLogin = await req('POST', '/api/login', { email: 'anitha@test.in', password: 'resetpassword123' });
    check('login with reset password', resetLogin.status === 200 && !!resetLogin.json.token, resetLogin.text);

    console.log('== automatic backups ==');
    await sleep(1300); // let at least one interval backup fire after startup
    const backupNames = fs.readdirSync(backupDir).filter((n) => n.endsWith('.json'));
    const newBackups = backupNames.filter((n) => n !== sentinelName);
    check('startup + interval backups created', newBackups.length >= 2, backupNames.join(','));
    check('backup filenames unique', new Set(backupNames).size === backupNames.length);
    check('pre-existing backup never overwritten',
      fs.readFileSync(path.join(backupDir, sentinelName), 'utf8') === sentinelBody);
    let allValid = true, hasUsers = false;
    for (const n of newBackups) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(backupDir, n), 'utf8'));
        if (Array.isArray(parsed.users) && parsed.users.length) hasUsers = true;
      } catch { allValid = false; }
    }
    check('all backups are valid JSON snapshots', allValid);
    check('latest backups contain registered users', hasUsers);
    const health = await req('GET', '/health');
    check('health reports last backup', !!health.json.lastBackup && backupNames.includes(health.json.lastBackup), health.text);

  } finally {
    server.kill();
    try { fs.unlinkSync(dataFile); } catch {}
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) { console.log('--- server log ---\n' + serverLog); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
