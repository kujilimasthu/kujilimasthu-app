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
  let server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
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
    check('landing page present (logged-out first screen)',
      home.text.includes('renderLanding') && home.text.includes('Register Now') &&
      home.text.includes('Real people.') && home.text.includes('How Kujilimasthu works') &&
      home.text.includes('Premium FREE for women') && home.text.includes('₹49 one-time') &&
      home.text.includes('Free vs Premium') && home.text.includes('No separate charges') &&
      home.text.includes('No monthly charge') && home.text.includes('No auto-renewal') &&
      home.text.includes('Hide my photo') && home.text.includes('Back to home'));
    check('redesign: Women wording, example profiles, white-pink palette',
      home.text.includes('Premium FREE for women') && home.text.includes('Women pay ₹0') &&
      home.text.includes('Example profile') && home.text.includes('See how profiles look') &&
      home.text.includes('--bg:#fff7f9') && home.text.includes('--pink:#d81b60') &&
      !/\bGirls\b/.test(home.text) && !/\bgirls\b/.test(home.text));
    check('no monthly pricing / voice-verified claim anywhere in app page',
      !home.text.includes('₹49/month') && !home.text.includes('/month</small>') &&
      !home.text.includes('Voice-verified') && !home.text.includes('50/day'));
    check('logged-out routing goes to landing, not registration form',
      home.text.includes('if (!me) return renderLanding();'));
    check('GET /logo.webp', (await fetch(BASE + '/logo.webp')).status === 200);
    check('GET /hero.jpg', (await fetch(BASE + '/hero.jpg')).status === 200);
    check('landing hero image + why-best section',
      home.text.includes('/hero.jpg') && home.text.includes('Why Kujilimasthu is the best') &&
      home.text.includes('How Kujilimasthu works'));
    check('GET /manifest.webmanifest', (await req('GET', '/manifest.webmanifest')).status === 200);
    check('GET /admin serves app shell', (await req('GET', '/admin')).text.includes('Kujilimasthu'));
    for (const p of ['/terms', '/privacy', '/refund', '/grievance']) {
      const r = await req('GET', p);
      check('GET ' + p, r.status === 200 && r.text.includes('support@kujilimasthu.com'));
    }
    const termsPage = await req('GET', '/terms');
    const refundPage = await req('GET', '/refund');
    check('legal pages: one-time ₹49, no monthly/per-month pricing',
      termsPage.text.includes('one-time payment of ₹49') && refundPage.text.includes('one-time payment of ₹49') &&
      !termsPage.text.includes('per month') && !refundPage.text.includes('per month') &&
      !termsPage.text.includes('₹49/month') && !refundPage.text.includes('₹49/month') &&
      refundPage.text.includes('no monthly charge') && refundPage.text.includes('no auto-renewal'));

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
    const meAApproved = await req('GET', '/api/me', null, a.json.token);
    check('approved woman: Premium FREE effective without paid flag',
      meAApproved.json.user.premium === true && meAApproved.json.user.premiumFree === true &&
      meAApproved.json.user.premiumPaid === false, meAApproved.text.slice(0, 250));
    const meBFree = await req('GET', '/api/me', null, b.json.token);
    check('approved man without payment: not premium',
      meBFree.json.user.premium === false && meBFree.json.user.premiumFree === false);
    const deckBFree = await req('GET', '/api/deck', null, b.json.token);
    check('free man can view profiles in deck',
      deckBFree.status === 200 && deckBFree.json.deck.some((u) => u.id === a.json.user.id && !!u.photo), deckBFree.text.slice(0, 200));
    const likeA = await req('POST', '/api/swipe', { toId: b.json.user.id, action: 'like' }, a.json.token);
    check('A (woman, Premium FREE) likes B, no match yet', likeA.status === 200 && likeA.json.matched === false, likeA.text);
    const likesBFree = await req('GET', '/api/likes', null, b.json.token);
    check('who-liked-you is premium-gated (count only)',
      likesBFree.json.count === 1 && likesBFree.json.premiumRequired === true && likesBFree.json.likes.length === 0, likesBFree.text);
    const freeLike = await req('POST', '/api/swipe', { toId: a.json.user.id, action: 'like' }, b.json.token);
    check('free man like -> 403 premiumRequired',
      freeLike.status === 403 && freeLike.json.premiumRequired === true && /one-time/i.test(freeLike.json.error), freeLike.text);
    const freeSuper = await req('POST', '/api/swipe', { toId: a.json.user.id, action: 'super' }, b.json.token);
    check('free man super-like -> 403 premiumRequired',
      freeSuper.status === 403 && freeSuper.json.premiumRequired === true, freeSuper.text);
    const freePass = await req('POST', '/api/swipe', { toId: a.json.user.id, action: 'pass' }, b.json.token);
    check('free man pass is allowed', freePass.status === 200 && freePass.json.matched === false, freePass.text);
    const premOnEarly = await req('POST', '/api/admin/premium', { userId: b.json.user.id, premium: true }, at);
    check('admin activates one-time premium for man', premOnEarly.status === 200 && premOnEarly.json.premium === true);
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
    check('premium config ₹49 one-time, razorpay placeholder off',
      cfg.json.amountPaise === 4900 && cfg.json.label === '₹49 one-time' && cfg.json.billing === 'one-time' &&
      /one-time/i.test(cfg.json.note) && /women get Premium FREE/i.test(cfg.json.note) &&
      cfg.json.razorpayConfigured === false, cfg.text);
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
    const premReqWoman = await req('POST', '/api/premium/request', {}, a.json.token);
    check('woman premium request: already active free, no payment',
      premReqWoman.status === 200 && premReqWoman.json.alreadyPremium === true &&
      /FREE for women/.test(premReqWoman.json.message), premReqWoman.text);
    check('app page premium card: one-time + women-free-active copy',
      home.text.includes('Premium FREE for women — active') && home.text.includes('one-time') &&
      home.text.includes('Chat with your matches') && home.text.includes('free for everyone') && !home.text.includes('Chat is Premium') && !home.text.includes('Change password'));
    check('premium UI: SVG icons, plan card, upgrade UPI modal',
      home.text.includes('IC_CROWN') && home.text.includes('IC_DISCOVER') && home.text.includes('IC_HEART') &&
      home.text.includes('Your plan: Free') && home.text.includes('Premium active') &&
      home.text.includes('Premium FREE for women') && home.text.includes('Upgrade to Premium') &&
      home.text.includes('showPremiumGate') && home.text.includes('Copy UPI ID') &&
      home.text.includes('Pay ₹49 with UPI app') && home.text.includes('I have paid — request Premium'));
    check('landing: premium price cards, free match chat, real photos',
      home.text.includes('price-card premium') && home.text.includes('Women pay ₹0') &&
      home.text.includes('Chat with your matches') && home.text.includes('/photo-cafe.jpg') &&
      home.text.includes('/photo-date.jpg') && home.text.includes('real stock photographs'));
    check('likes tab: count, blurred free preview, view/share, matches state',
      home.text.includes('Who liked you') && home.text.includes('blur-preview') &&
      home.text.includes('View full details') && home.text.includes('See more profiles') &&
      home.text.includes('Share profile') && home.text.includes('navigator.share') &&
      home.text.includes('No likes yet') && home.text.includes('No matches yet') &&
      home.text.includes('Your matches'));
    check('no emoji nav/action icons; standard logo + zero external requests',
      !home.text.includes("'🔥'") && !home.text.includes("'👤'") && !home.text.includes('>❤️</button>') &&
      home.text.includes('logo-std') && !/https?:\/\/(?!www\.kujilimasthu\.com)/.test(home.text.replace('https://www.kujilimasthu.com','')));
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

    console.log('== hide my photo (women) ==');
    const DIVYA_PHOTO = TINY_JPEG + 'DIVYA-REAL-PHOTO-MARKER';
    const mkApproved = async (name, email, gender, seeking, age, photo) => {
      const u = await mk(name, email, gender, seeking, age);
      await req('POST', '/api/verification/start', {}, u.json.token);
      await req('POST', '/api/verification/submit', { photo, selfie: photo }, u.json.token);
      await req('POST', '/api/admin/verify', { userId: u.json.user.id, decision: 'approve' }, at);
      return u;
    };
    const divya = await mkApproved('Divya', 'divya@test.in', 'woman', 'man', 25, DIVYA_PHOTO);
    const karthik = await mkApproved('Karthik', 'karthik@test.in', 'man', 'woman', 27, TINY_JPEG + 'KARTHIK');
    const gopi = await mkApproved('Gopi', 'gopi@test.in', 'man', 'woman', 29, TINY_JPEG + 'GOPI');
    const meDivya0 = await req('GET', '/api/me', null, divya.json.token);
    check('hide photo default OFF for new woman member',
      meDivya0.json.user.hidePhoto === false && meDivya0.json.user.photo === DIVYA_PHOTO, meDivya0.text.slice(0, 200));
    check('approved woman Divya: effective Premium FREE, no paid flag',
      meDivya0.json.user.premium === true && meDivya0.json.user.premiumFree === true &&
      meDivya0.json.user.premiumPaid === false, meDivya0.text.slice(0, 250));
    const deckGopi0 = await req('GET', '/api/deck', null, gopi.json.token);
    const divyaInDeck0 = deckGopi0.json.deck.find((u) => u.id === divya.json.user.id);
    check('photo visible in deck before hiding',
      !!divyaInDeck0 && divyaInDeck0.photo === DIVYA_PHOTO && divyaInDeck0.photoHidden === false);
    const gopiFreeLike = await req('POST', '/api/swipe', { toId: divya.json.user.id, action: 'like' }, gopi.json.token);
    check('free man Gopi like -> 403 premiumRequired',
      gopiFreeLike.status === 403 && gopiFreeLike.json.premiumRequired === true, gopiFreeLike.text);
    const anithaForGopi = deckGopi0.json.deck.find((u) => u.name === 'Anitha');
    const gopiPass = await req('POST', '/api/swipe', { toId: anithaForGopi.id, action: 'pass' }, gopi.json.token);
    check('free man Gopi pass allowed', gopiPass.status === 200, gopiPass.text);
    const maleHide = await req('POST', '/api/profile', { hidePhoto: true }, karthik.json.token);
    check('male cannot enable hide photo', maleHide.status === 403, maleHide.text);
    const meKarthik = await req('GET', '/api/me', null, karthik.json.token);
    check('male hidePhoto stays false', meKarthik.json.user.hidePhoto === false);
    const hideOn = await req('POST', '/api/profile', { hidePhoto: true }, divya.json.token);
    check('woman enables hide photo, own photo still visible to herself',
      hideOn.status === 200 && hideOn.json.user.hidePhoto === true && hideOn.json.user.photo === DIVYA_PHOTO, hideOn.text.slice(0, 200));
    const deckKarthik = await req('GET', '/api/deck', null, karthik.json.token);
    const divyaHidden = deckKarthik.json.deck.find((u) => u.id === divya.json.user.id);
    check('non-match deck: photo null + photoHidden true',
      !!divyaHidden && divyaHidden.photo === null && divyaHidden.photoHidden === true, deckKarthik.text.slice(0, 300));
    check('non-match deck response contains no real photo data',
      !deckKarthik.text.includes('DIVYA-REAL-PHOTO-MARKER'));
    // Who-liked-you (premium) must not leak either, before any match.
    await req('POST', '/api/swipe', { toId: karthik.json.user.id, action: 'like' }, divya.json.token);
    await req('POST', '/api/admin/premium', { userId: karthik.json.user.id, premium: true }, at);
    const likesKarthik = await req('GET', '/api/likes', null, karthik.json.token);
    const divyaLiker = likesKarthik.json.likes.find((u) => u.id === divya.json.user.id);
    check('premium who-liked-you: hidden photo not leaked',
      !!divyaLiker && divyaLiker.photo === null && divyaLiker.photoHidden === true &&
      !likesKarthik.text.includes('DIVYA-REAL-PHOTO-MARKER'), likesKarthik.text.slice(0, 300));
    const adminUsers = await req('GET', '/api/admin/users', null, at);
    const divyaAdmin = adminUsers.json.users.find((u) => u.id === divya.json.user.id);
    check('admin members view still sees real photo + hide flag',
      !!divyaAdmin && divyaAdmin.photo === DIVYA_PHOTO && divyaAdmin.hidePhoto === true);
    check('admin members view indicates woman premium-free (raw flag still false)',
      !!divyaAdmin && divyaAdmin.premium === false && divyaAdmin.premiumFree === true &&
      divyaAdmin.effectivePremium === true && divyaAdmin.premiumRequest === false, JSON.stringify(divyaAdmin).slice(0, 250));
    // Mutual match reveals the photo.
    const likeBack = await req('POST', '/api/swipe', { toId: divya.json.user.id, action: 'like' }, karthik.json.token);
    check('match celebration shows real photo to match',
      likeBack.json.matched === true && likeBack.json.match.photo === DIVYA_PHOTO && likeBack.json.match.photoHidden === false, likeBack.text.slice(0, 300));
    const matchesKarthik = await req('GET', '/api/matches', null, karthik.json.token);
    const divyaMatch = matchesKarthik.json.matches.find((u) => u.id === divya.json.user.id);
    check('matches list shows real photo to match', !!divyaMatch && divyaMatch.photo === DIVYA_PHOTO);
    const chatKarthik = await req('GET', '/api/messages/' + divya.json.user.id, null, karthik.json.token);
    check('chat profile shows real photo to match',
      chatKarthik.json.with.photo === DIVYA_PHOTO && chatKarthik.json.with.photoHidden === false, chatKarthik.text.slice(0, 200));
    // Existing match + free member: chat with matches is FREE.
    await req('POST', '/api/admin/premium', { userId: karthik.json.user.id, premium: false }, at);
    const freeChatSend = await req('POST', '/api/messages/' + divya.json.user.id, { text: 'hi' }, karthik.json.token);
    check('free man can chat with match (send)',
      freeChatSend.status === 201, freeChatSend.text);
    const freeChatRead = await req('GET', '/api/messages/' + divya.json.user.id, null, karthik.json.token);
    check('free man can chat with match (read)',
      freeChatRead.status === 200 && freeChatRead.json.messages.length === 1, freeChatRead.text);
    const matchesFreeKarthik = await req('GET', '/api/matches', null, karthik.json.token);
    check('free man existing match still listed (nothing deleted)',
      matchesFreeKarthik.json.matches.some((u) => u.id === divya.json.user.id), matchesFreeKarthik.text.slice(0, 200));
    const womanChatSend = await req('POST', '/api/messages/' + karthik.json.user.id, { text: 'Vanakkam Karthik!' }, divya.json.token);
    check('woman (Premium FREE) can chat with match without paying',
      womanChatSend.status === 201, womanChatSend.text);
    await req('POST', '/api/admin/premium', { userId: karthik.json.user.id, premium: true }, at);
    const premChatSend = await req('POST', '/api/messages/' + divya.json.user.id, { text: 'Vanakkam Divya!' }, karthik.json.token);
    const premChatRead = await req('GET', '/api/messages/' + divya.json.user.id, null, karthik.json.token);
    check('premium man chat send + read unlocked',
      premChatSend.status === 201 && premChatRead.status === 200 && premChatRead.json.messages.length === 3,
      premChatRead.text.slice(0, 200));
    // A different non-match still cannot see it.
    const deckGopi1 = await req('GET', '/api/deck', null, gopi.json.token);
    const divyaForGopi = deckGopi1.json.deck.find((u) => u.id === divya.json.user.id);
    check('other non-match still sees hidden placeholder data',
      !!divyaForGopi && divyaForGopi.photo === null && divyaForGopi.photoHidden === true &&
      !deckGopi1.text.includes('DIVYA-REAL-PHOTO-MARKER'));
    // Turning it off restores deck photo; turning back on hides again.
    const hideOff = await req('POST', '/api/profile', { hidePhoto: false }, divya.json.token);
    check('woman disables hide photo', hideOff.status === 200 && hideOff.json.user.hidePhoto === false);
    const deckGopi2 = await req('GET', '/api/deck', null, gopi.json.token);
    const divyaRestored = deckGopi2.json.deck.find((u) => u.id === divya.json.user.id);
    check('disabling restores photo in deck',
      !!divyaRestored && divyaRestored.photo === DIVYA_PHOTO && divyaRestored.photoHidden === false);
    await req('POST', '/api/profile', { hidePhoto: true }, divya.json.token);
    const deckGopi3 = await req('GET', '/api/deck', null, gopi.json.token);
    check('re-enabling hides photo again',
      deckGopi3.json.deck.find((u) => u.id === divya.json.user.id)?.photo === null &&
      !deckGopi3.text.includes('DIVYA-REAL-PHOTO-MARKER'));
    // Block closes match/chat, so the photo is unreachable again.
    await req('POST', '/api/block', { userId: divya.json.user.id }, karthik.json.token);
    const matchesAfterBlock2 = await req('GET', '/api/matches', null, karthik.json.token);
    const chatAfterBlock2 = await req('GET', '/api/messages/' + divya.json.user.id, null, karthik.json.token);
    check('after block, match + chat (and photo) are gone',
      !matchesAfterBlock2.json.matches.some((u) => u.id === divya.json.user.id) && chatAfterBlock2.status === 403);
    // Admin verification queue sees the real photo even with hide ON.
    const hema = await mk('Hema', 'hema@test.in', 'woman', 'man', 24);
    await req('POST', '/api/profile', { hidePhoto: true }, hema.json.token);
    await req('POST', '/api/verification/start', {}, hema.json.token);
    await req('POST', '/api/verification/submit', { photo: TINY_JPEG + 'HEMA-MARKER', selfie: TINY_JPEG + 'HEMA-MARKER' }, hema.json.token);
    const queueHema = await req('GET', '/api/admin/queue', null, at);
    const hemaQueued = queueHema.json.queue.find((u) => u.id === hema.json.user.id);
    check('admin verification queue sees real photo despite hide ON',
      !!hemaQueued && hemaQueued.photo === TINY_JPEG + 'HEMA-MARKER');
    check('app page has hide-photo toggle + placeholder copy',
      home.text.includes('Hide my photo') && home.text.includes('Only people you match with can see your photo') &&
      home.text.includes('Photo hidden'));

    console.log('== edit profile / locked email / prompts ==');
    const editGopi = await req('POST', '/api/profile', {
      name: 'Gopi Kumar', age: 30, city: 'Coimbatore', bio: 'Simple, kind, family first.',
      interests: ['Music', 'Travel', 'Music', 'Custom Hobby'],
      prompts: [
        { question: 'A perfect Sunday is...', answer: 'Filter coffee and a long drive' },
        { question: "I'm looking for...", answer: 'Someone kind and honest' },
        { question: 'bad question no mark', answer: 'dropped' }
      ],
      lookingFor: 'serious',
      lifestyle: { food: 'veg', smoking: 'no', drinking: 'occasionally', languages: ['Tamil', 'English'], education: 'B.E.', work: 'Engineer' }
    }, gopi.json.token);
    check('edit profile saves name/age/city/bio/interests/prompts/lookingFor/lifestyle',
      editGopi.status === 200 && editGopi.json.user.name === 'Gopi Kumar' && editGopi.json.user.age === 30 &&
      editGopi.json.user.city === 'Coimbatore' && editGopi.json.user.interests.length === 3 &&
      editGopi.json.user.prompts.length === 2 && editGopi.json.user.prompts[0].answer.includes('Filter coffee') &&
      editGopi.json.user.lookingFor === 'serious' && editGopi.json.user.lifestyle.food === 'veg' &&
      editGopi.json.user.lifestyle.languages.join(',') === 'Tamil,English' &&
      editGopi.json.user.profileComplete === true, editGopi.text.slice(0, 300));
    const emailChange = await req('POST', '/api/profile', { email: 'newmail@test.in', city: 'Hacked' }, gopi.json.token);
    check('email change rejected server-side (locked)', emailChange.status === 400 && /locked/i.test(emailChange.json.error), emailChange.text);
    const meGopiAfter = await req('GET', '/api/me', null, gopi.json.token);
    check('email + profile unchanged after locked-email attempt',
      meGopiAfter.json.user.email === 'gopi@test.in' && meGopiAfter.json.user.city === 'Coimbatore');
    const sameEmail = await req('POST', '/api/profile', { email: 'gopi@test.in', city: 'Coimbatore' }, gopi.json.token);
    check('same email in profile save is allowed (no-op)', sameEmail.status === 200);
    const badAge = await req('POST', '/api/profile', { age: 16 }, gopi.json.token);
    check('edit age under 18 rejected', badAge.status === 400, badAge.text);
    const deckDivya = await req('GET', '/api/deck', null, divya.json.token);
    const gopiInDeck = deckDivya.json.deck.find((u) => u.id === gopi.json.user.id);
    check('deck card carries prompts/lookingFor/lifestyle/interests, no email',
      !!gopiInDeck && gopiInDeck.prompts.length === 2 && gopiInDeck.lookingFor === 'serious' &&
      gopiInDeck.lifestyle.work === 'Engineer' && gopiInDeck.interests.includes('Custom Hobby') &&
      !('email' in gopiInDeck), deckDivya.text.slice(0, 300));

    console.log('== delete account request / admin accept-decline ==');
    const meenaReg = await req('POST', '/api/register', {
      name: 'Meena', email: 'meena@test.in', password: 'password123', age: 25, gender: 'woman', seeking: 'man',
      city: 'Salem', bio: 'Cheerful', interests: ['Dance'], confirm18: true, acceptTerms: true,
      prompts: [{ question: 'My simple pleasure...', answer: 'Evening tea and old songs' }],
      lookingFor: 'marriage', lifestyle: { food: 'veg', languages: 'Tamil,English' }
    });
    check('register with prompts/lookingFor/lifestyle',
      meenaReg.status === 201 && meenaReg.json.user.prompts.length === 1 &&
      meenaReg.json.user.lookingFor === 'marriage' && meenaReg.json.user.lifestyle.languages.length === 2, meenaReg.text.slice(0, 250));
    await req('POST', '/api/verification/start', {}, meenaReg.json.token);
    await req('POST', '/api/verification/submit', { photo: TINY_JPEG + 'MEENA', selfie: TINY_JPEG + 'MEENA' }, meenaReg.json.token);
    await req('POST', '/api/admin/verify', { userId: meenaReg.json.user.id, decision: 'approve' }, at);
    const ravi = await mkApproved('Ravi', 'ravi@test.in', 'man', 'woman', 29, TINY_JPEG + 'RAVI');
    await req('POST', '/api/admin/premium', { userId: ravi.json.user.id, premium: true }, at);
    await req('POST', '/api/swipe', { toId: ravi.json.user.id, action: 'like' }, meenaReg.json.token);
    const likesRavi = await req('GET', '/api/likes', null, ravi.json.token);
    const meenaLiker = likesRavi.json.likes.find((u) => u.id === meenaReg.json.user.id);
    check('likes detail data carries prompts/lookingFor',
      !!meenaLiker && meenaLiker.prompts[0].question === 'My simple pleasure...' && meenaLiker.lookingFor === 'marriage');
    await req('POST', '/api/swipe', { toId: meenaReg.json.user.id, action: 'like' }, ravi.json.token);
    await req('POST', '/api/messages/' + ravi.json.user.id, { text: 'Vanakkam Ravi' }, meenaReg.json.token);
    const delNoAuth = await req('POST', '/api/account/delete-request', { confirm: true });
    check('delete request requires login', delNoAuth.status === 401);
    const delNoConfirm = await req('POST', '/api/account/delete-request', {}, meenaReg.json.token);
    check('delete request requires explicit confirmation', delNoConfirm.status === 400, delNoConfirm.text);
    const delReq = await req('POST', '/api/account/delete-request', { confirm: true }, meenaReg.json.token);
    check('delete request created + mailto draft to support',
      delReq.status === 200 && delReq.json.deletionRequest.status === 'pending' &&
      delReq.json.mailto.startsWith('mailto:support@kujilimasthu.com') &&
      decodeURIComponent(delReq.json.mailto).includes('meena@test.in'), delReq.text.slice(0, 250));
    const delDup = await req('POST', '/api/account/delete-request', { confirm: true }, meenaReg.json.token);
    check('duplicate delete request is idempotent', delDup.json.deletionRequest.id === delReq.json.deletionRequest.id);
    const meMeenaPending = await req('GET', '/api/me', null, meenaReg.json.token);
    check('member sees pending deletion state', meMeenaPending.json.user.deletionRequest?.status === 'pending');
    const delQueueNoAuth = await req('GET', '/api/admin/deletion-requests');
    check('deletion queue requires admin', delQueueNoAuth.status === 401);
    const delQueue = await req('GET', '/api/admin/deletion-requests', null, at);
    check('admin deletion queue shows member info',
      delQueue.json.requests.some((x) => x.id === delReq.json.deletionRequest.id && x.email === 'meena@test.in' && x.name === 'Meena'), delQueue.text.slice(0, 250));
    const decline = await req('POST', '/api/admin/deletion-request', { requestId: delReq.json.deletionRequest.id, decision: 'decline' }, at);
    check('admin declines deletion', decline.status === 200 && decline.json.decision === 'decline', decline.text);
    const meMeenaDeclined = await req('GET', '/api/me', null, meenaReg.json.token);
    check('declined: account stays, pending cleared, decline noted',
      meMeenaDeclined.status === 200 && meMeenaDeclined.json.user.deletionRequest === null &&
      !!meMeenaDeclined.json.user.deletionDeclinedAt);
    const delReq2 = await req('POST', '/api/account/delete-request', { confirm: true }, meenaReg.json.token);
    const delCancel = await req('POST', '/api/account/delete-request/cancel', {}, meenaReg.json.token);
    const meMeenaCancelled = await req('GET', '/api/me', null, meenaReg.json.token);
    check('member can cancel delete request',
      delReq2.status === 200 && delCancel.status === 200 && meMeenaCancelled.json.user.deletionRequest === null);
    const delReq3 = await req('POST', '/api/account/delete-request', { confirm: true }, meenaReg.json.token);
    const accept = await req('POST', '/api/admin/deletion-request', { requestId: delReq3.json.deletionRequest.id, decision: 'accept' }, at);
    check('admin accepts deletion', accept.status === 200 && accept.json.decision === 'accept', accept.text);
    const meMeenaGone = await req('GET', '/api/me', null, meenaReg.json.token);
    check('accepted: session revoked / account gone', meMeenaGone.status === 401);
    const loginMeenaGone = await req('POST', '/api/login', { email: 'meena@test.in', password: 'password123' });
    check('accepted: cannot log in again', loginMeenaGone.status === 401);
    const adminUsersAfterDel = await req('GET', '/api/admin/users', null, at);
    check('accepted: removed from admin members', !adminUsersAfterDel.json.users.some((u) => u.email === 'meena@test.in'));
    const matchesRaviAfter = await req('GET', '/api/matches', null, ravi.json.token);
    const chatRaviAfter = await req('GET', '/api/messages/' + meenaReg.json.user.id, null, ravi.json.token);
    const likesRaviAfter = await req('GET', '/api/likes', null, ravi.json.token);
    check('accepted: match/chat/likes removed for partner',
      !matchesRaviAfter.json.matches.some((u) => u.id === meenaReg.json.user.id) &&
      chatRaviAfter.status === 403 &&
      !likesRaviAfter.json.likes.some((u) => u.id === meenaReg.json.user.id));
    check('profile UI: edit, locked email, prompts, reset, delete confirm',
      home.text.includes('Edit profile') && home.text.includes('Email (locked)') &&
      home.text.includes('email is locked and cannot be changed') &&
      home.text.includes('A perfect Sunday is...') && home.text.includes('Discover about me') &&
      home.text.includes('Complete your profile') && !home.text.includes('Change password') &&
      home.text.includes('Reset password') && home.text.includes('Delete my account') &&
      home.text.includes('Do you really want to delete') && home.text.includes('Yes, request deletion') &&
      home.text.includes('Cancel delete request') && home.text.includes('Deletion requests') &&
      home.text.includes('Accept — delete account') && home.text.includes('Decline — keep account'));

    console.log('== old data compatibility (no hidePhoto field) ==');
    server.kill();
    await sleep(300);
    const OLD_PHOTO = TINY_JPEG + 'OLD-DATA-PHOTO-MARKER';
    const seedWomen = Array.from({ length: 55 }, (_, i) => ({
      id: 'seedwoman' + String(i).padStart(15, '0'), name: 'SeedWoman' + i, email: 'seed' + i + '@test.in',
      salt: 'x', passHash: 'x', age: 25, gender: 'woman', seeking: 'man', city: 'Chennai', bio: '', interests: [],
      photo: TINY_JPEG + 'SEED' + i, selfie: TINY_JPEG + 'SEED' + i, pose: 'Thumbs up',
      verifyStatus: 'approved', premium: false, premiumRequest: false, createdAt: '2026-12-22T00:00:00.000Z'
    }));
    const oldDb = {
      users: [
        { id: 'oldwoman0000000000000001', name: 'OldWoman', email: 'oldw@test.in', salt: 'x', passHash: 'x',
          age: 26, gender: 'woman', seeking: 'man', city: 'Madurai', bio: '', interests: [],
          photo: OLD_PHOTO, selfie: OLD_PHOTO, pose: 'Thumbs up', verifyStatus: 'approved',
          premium: false, premiumRequest: false, createdAt: '2026-12-22T00:00:00.000Z' },
        { id: 'oldman000000000000000001', name: 'OldMan', email: 'oldm@test.in', salt: 'x', passHash: 'x',
          age: 28, gender: 'man', seeking: 'woman', city: 'Madurai', bio: '', interests: [],
          photo: TINY_JPEG + 'OLDMAN', selfie: TINY_JPEG + 'OLDMAN', pose: 'Thumbs up', verifyStatus: 'approved',
          premium: false, premiumRequest: false, createdAt: '2026-12-22T00:00:00.000Z' },
        { id: 'oldpremiumman00000000001', name: 'OldPremiumMan', email: 'oldp@test.in', salt: 'x', passHash: 'x',
          age: 29, gender: 'man', seeking: 'woman', city: 'Madurai', bio: '', interests: [],
          photo: TINY_JPEG + 'OLDPREMIUMMAN', selfie: TINY_JPEG + 'OLDPREMIUMMAN', pose: 'Thumbs up', verifyStatus: 'approved',
          premium: true, premiumRequest: false, createdAt: '2026-12-22T00:00:00.000Z' },
        ...seedWomen
      ],
      swipes: [], messages: [], reports: [], blocks: [],
      sessions: { 'old-token-woman': 'oldwoman0000000000000001', 'old-token-man': 'oldman000000000000000001', 'old-token-premium-man': 'oldpremiumman00000000001' },
      passwordResets: []
    };
    fs.writeFileSync(dataFile, JSON.stringify(oldDb));
    server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(PORT), DATA_FILE: dataFile, BACKUP_DIR: backupDir, BACKUP_INTERVAL_MS: '1000', BACKUP_KEEP: '50', ADMIN_USER: 'admin', ADMIN_PASS: 'test-admin-pass' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stdout.on('data', (d) => { serverLog += d; });
    server.stderr.on('data', (d) => { serverLog += d; });
    for (let i = 0; i < 50; i++) {
      try { const h = await req('GET', '/health'); if (h.status === 200) break; } catch {}
      await sleep(200);
    }
    const meOld = await req('GET', '/api/me', null, 'old-token-woman');
    check('old account loads, hidePhoto defaults false, no re-registration',
      meOld.status === 200 && meOld.json.user.hidePhoto === false && meOld.json.user.photo === OLD_PHOTO, meOld.text.slice(0, 200));
    check('old approved woman gets Premium FREE effective (no migration)',
      meOld.json.user.premium === true && meOld.json.user.premiumFree === true && meOld.json.user.premiumPaid === false);
    check('old account: prompts/lookingFor/lifestyle default empty, incomplete, no deletion request',
      Array.isArray(meOld.json.user.prompts) && meOld.json.user.prompts.length === 0 &&
      meOld.json.user.lookingFor === '' && meOld.json.user.lifestyle.food === '' &&
      meOld.json.user.profileComplete === false && meOld.json.user.deletionRequest === null, meOld.text.slice(0, 300));
    const oldEdit = await req('POST', '/api/profile', {
      prompts: [{ question: 'Together we could...', answer: 'Watch the sunrise with coffee' }],
      lookingFor: 'serious', interests: ['Nature'], bio: 'Peaceful person'
    }, 'old-token-woman');
    check('old member can add prompts without re-registering',
      oldEdit.status === 200 && oldEdit.json.user.prompts.length === 1 && oldEdit.json.user.profileComplete === true, oldEdit.text.slice(0, 250));
    const oldDel = await req('POST', '/api/account/delete-request', { confirm: true }, 'old-token-man');
    const oldDelCancel = await req('POST', '/api/account/delete-request/cancel', {}, 'old-token-man');
    check('old member delete request + cancel works (no deletionRequests field in old file)',
      oldDel.status === 200 && oldDel.json.deletionRequest.status === 'pending' && oldDelCancel.status === 200, oldDel.text.slice(0, 200));
    const oldFreeLike = await req('POST', '/api/swipe', { toId: 'oldwoman0000000000000001', action: 'like' }, 'old-token-man');
    check('old free man like -> 403 premiumRequired',
      oldFreeLike.status === 403 && oldFreeLike.json.premiumRequired === true, oldFreeLike.text);
    const deckOldMan = await req('GET', '/api/deck', null, 'old-token-man');
    const oldInDeck = deckOldMan.json.deck.find((u) => u.id === 'oldwoman0000000000000001');
    check('old member photo visible in deck as before (default off)',
      !!oldInDeck && oldInDeck.photo === OLD_PHOTO && oldInDeck.photoHidden === false, deckOldMan.text.slice(0, 200));
    const oldHide = await req('POST', '/api/profile', { hidePhoto: true }, 'old-token-woman');
    const deckOldMan2 = await req('GET', '/api/deck', null, 'old-token-man');
    check('old member can enable hide, deck then hides photo',
      oldHide.status === 200 && oldHide.json.user.hidePhoto === true &&
      deckOldMan2.json.deck.find((u) => u.id === 'oldwoman0000000000000001')?.photo === null &&
      !deckOldMan2.text.includes('OLD-DATA-PHOTO-MARKER'));
    let unlimitedOk = 0;
    for (const w of seedWomen) {
      const r = await req('POST', '/api/swipe', { toId: w.id, action: 'like' }, 'old-token-premium-man');
      if (r.status === 200) unlimitedOk++;
    }
    check('premium man unlimited likes (55 likes, no 50/day cap)', unlimitedOk === 55, 'ok=' + unlimitedOk);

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
