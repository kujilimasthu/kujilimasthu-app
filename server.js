'use strict';
/*
 * Kujilimasthu - No Fake, Only Real Love
 * Standalone dating app server. Zero dependencies (Node >= 18 built-ins only),
 * no build step. Persistence is a single JSON file (DATA_FILE).
 *
 * WARNING (Render free tier): the filesystem is EPHEMERAL. data.json - users,
 * photos, matches, chats - is lost on redeploy / restart / spin-down cycles
 * that recreate the instance. This is fine for launch testing only. Before
 * real growth, move to a persistent database (e.g. Postgres) + object
 * storage for photos. See README.md.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'change-me';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
// Backups live next to the data file by default, so on Railway (DATA_FILE=
// /data/data.json) they land on the persistent volume at /data/backups and
// survive redeploys/updates. Override with BACKUP_DIR if ever needed.
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DATA_FILE), 'backups');
const BACKUP_KEEP = Math.max(1, parseInt(process.env.BACKUP_KEEP, 10) || 14);
const BACKUP_INTERVAL_MS = Math.max(1000, parseInt(process.env.BACKUP_INTERVAL_MS, 10) || 24 * 60 * 60 * 1000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 10 * 1024 * 1024; // photos arrive as compressed data URLs
const POSES = [
  'Thumbs up 👍', 'Peace / victory sign ✌️', 'Wave hello 👋',
  'Touch your chin with one hand', 'Point up with one finger ☝️',
  'Hold up three fingers', 'Touch your left ear', 'Smile and tilt your head'
];
const SUPPORT_EMAIL = 'support@kujilimasthu.com';
const UPI_ID = 'chinnuajesh@axl';
const UPI_PAY_LINK = 'upi://pay?pa=chinnuajesh@axl&pn=Kujilimasthu&am=49&cu=INR';

// ---------- persistence ----------
let db = { users: [], swipes: [], messages: [], reports: [], blocks: [], sessions: {}, passwordResets: [], deletionRequests: [] };
function loadDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = Object.assign(db, parsed);
    if (!Array.isArray(db.passwordResets)) db.passwordResets = [];
    if (!Array.isArray(db.deletionRequests)) db.deletionRequests = []; // old data files predate delete requests
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('data load failed, starting empty:', e.message);
  }
}
let saveTimer = null;
function saveDb() {
  // Debounced atomic-ish write (tmp + rename).
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) { console.error('data save failed:', e.message); }
  }, 50);
}
loadDb();

// ---------- automatic backups ----------
// A timestamped snapshot is taken on every startup (so an update/redeploy
// always preserves the pre-update data first) and then daily. Backup files
// are NEVER overwritten: each gets a unique name and is created with a
// no-overwrite link, so existing backups stay byte-for-byte intact.
// Rotation only deletes the oldest snapshots beyond BACKUP_KEEP.
let lastBackupAt = 0;
let lastBackupFile = null;
function backupStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    '-' + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
}
function pruneBackups() {
  let names;
  try { names = fs.readdirSync(BACKUP_DIR); } catch { return; }
  const backups = names
    .filter((n) => /^data-\d{4}-\d{2}-\d{2}-\d{6}(-\d+)?\.json$/.test(n))
    .sort(); // timestamped names sort oldest -> newest
  for (const name of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP))) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, name)); console.log('backup rotated out:', name); }
    catch (e) { console.error('backup prune failed:', name, e.message); }
  }
}
function takeBackup(reason) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = backupStamp(new Date());
    // Write to a unique tmp file first, then hard-link into place: linkSync
    // fails if the target exists, guaranteeing no old backup is overwritten.
    const tmp = path.join(BACKUP_DIR, '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex'));
    fs.writeFileSync(tmp, JSON.stringify(db), { flag: 'wx' });
    let name = null;
    for (let i = 0; i < 100 && !name; i++) {
      const candidate = 'data-' + stamp + (i ? '-' + i : '') + '.json';
      try { fs.linkSync(tmp, path.join(BACKUP_DIR, candidate)); name = candidate; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    try { fs.unlinkSync(tmp); } catch {}
    if (!name) throw new Error('could not find a free backup filename');
    lastBackupAt = Date.now();
    lastBackupFile = name;
    console.log('backup saved (' + reason + '):', path.join(BACKUP_DIR, name));
    pruneBackups();
    return name;
  } catch (e) {
    console.error('backup failed (' + reason + '):', e.message);
    return null;
  }
}
takeBackup('startup');
const backupTimer = setInterval(() => {
  if (Date.now() - lastBackupAt >= BACKUP_INTERVAL_MS) takeBackup('daily');
}, Math.min(BACKUP_INTERVAL_MS, 60 * 60 * 1000));
if (backupTimer.unref) backupTimer.unref();

// ---------- helpers ----------
const id = () => crypto.randomBytes(12).toString('hex');
const now = () => new Date().toISOString();
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
}
function checkPassword(password, salt, expected) {
  const got = Buffer.from(hashPassword(password, salt), 'hex');
  const want = Buffer.from(expected, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Photo privacy: a woman may hide her profile photo from non-matches.
// This is enforced here, on the server: when hidePhoto is on and the viewer
// is not the member herself and not a mutual match, the real photo data is
// never included in the response (photo: null, photoHidden: true), so there
// is nothing for the client to un-blur. Matched members (matches list, chat,
// match celebration) see the real photo; if the match is blocked/removed the
// member disappears from those views and the photo is hidden again. Old data
// files without the hidePhoto field read as false (photo visible, as before).
function photoHiddenFor(u, viewerId) {
  return u.gender === 'woman' && u.hidePhoto === true &&
    viewerId !== u.id && !isMatch(viewerId, u.id);
}
// Premium model (Rajesh, 2026-12-23): ONE-TIME ₹49 unlocks everything
// (like/super-like, see who liked you, chat with matches, unlimited swipes)
// with no separate per-feature charges and no monthly/auto-renew charge.
// Free members can only view profiles and pass. Women get Premium FREE:
// an approved woman is effectively Premium automatically, with no payment
// and no manual activation step. The stored `premium` boolean is the paid /
// admin-granted flag; effectivePremium() is what gating must use everywhere.
function premiumFreeForGirls(u) {
  return u.gender === 'woman' && u.verifyStatus === 'approved';
}
function effectivePremium(u) {
  return !!u.premium || premiumFreeForGirls(u);
}
const PREMIUM_REQUIRED_MSG = 'Premium required. One-time ₹49 unlocks everything: like, see who liked you and chat. No monthly charge, no separate charges. Women get Premium FREE.';
function requirePremium(res, user) {
  if (effectivePremium(user)) return true;
  sendJson(res, 403, { error: PREMIUM_REQUIRED_MSG, premiumRequired: true });
  return false;
}
// ----- Hinge-style profile details (prompts / looking-for / lifestyle) -----
// All optional and backward compatible: old records without these fields
// read as empty, and members are prompted in Profile to complete them.
const LOOKING_FOR = ['serious', 'casual', 'friendship', 'marriage'];
const PROMPT_QUESTIONS = [
  'A perfect Sunday is...', "I'm looking for...", 'Two truths and a lie...',
  'My simple pleasure...', 'Together we could...', 'The way to my heart is...',
  'A life goal of mine...', 'I geek out on...'
];
function cleanInterests(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const t = String(x || '').trim().slice(0, 30);
    if (t && !out.some((y) => y.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= 12) break;
  }
  return out;
}
function cleanPrompts(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const q = String(x.question || '').trim().slice(0, 80);
    const a = String(x.answer || '').trim().slice(0, 160);
    if (!q || !a) continue;
    // Question must be one of ours, or a short custom question ending in .../?
    if (!PROMPT_QUESTIONS.includes(q) && !/(\.\.\.|\?)$/.test(q)) continue;
    if (out.some((y) => y.question === q)) continue;
    out.push({ question: q, answer: a });
    if (out.length >= 3) break;
  }
  return out;
}
function cleanLifestyle(v) {
  const src = (v && typeof v === 'object') ? v : {};
  const pick = (val, allowed) => allowed.includes(val) ? val : '';
  return {
    food: pick(src.food, ['veg', 'non-veg', 'eggetarian']),
    smoking: pick(src.smoking, ['no', 'occasionally', 'yes']),
    drinking: pick(src.drinking, ['no', 'occasionally', 'yes']),
    languages: Array.isArray(src.languages)
      ? src.languages.map((x) => String(x || '').trim().slice(0, 24)).filter(Boolean).slice(0, 6)
      : String(src.languages || '').split(',').map((x) => x.trim().slice(0, 24)).filter(Boolean).slice(0, 6),
    education: String(src.education || '').trim().slice(0, 60),
    work: String(src.work || '').trim().slice(0, 60)
  };
}
function profileDetails(u) {
  return {
    prompts: cleanPrompts(u.prompts),
    lookingFor: LOOKING_FOR.includes(u.lookingFor) ? u.lookingFor : '',
    lifestyle: cleanLifestyle(u.lifestyle)
  };
}
function profileComplete(u) {
  const d = profileDetails(u);
  return !!(u.bio && cleanInterests(u.interests).length && d.prompts.length && d.lookingFor);
}
function pendingDeletion(userId) {
  return db.deletionRequests.find((r) => r.userId === userId && r.status === 'pending') || null;
}
function publicUser(u, viewerId) {
  const hidden = photoHiddenFor(u, viewerId);
  return {
    id: u.id, name: u.name, age: u.age, gender: u.gender, seeking: u.seeking,
    city: u.city, bio: u.bio, interests: cleanInterests(u.interests),
    prompts: profileDetails(u).prompts, lookingFor: profileDetails(u).lookingFor,
    lifestyle: profileDetails(u).lifestyle,
    photo: hidden ? null : (u.photo || null), photoHidden: hidden,
    verified: u.verifyStatus === 'approved', premium: effectivePremium(u)
  };
}
function meUser(u) {
  return Object.assign(publicUser(u, u.id), {
    email: u.email, selfie: u.selfie || null, verifyStatus: u.verifyStatus, rejectReason: u.rejectReason || null,
    pose: u.pose || null, premiumRequest: !!u.premiumRequest, hidePhoto: !!u.hidePhoto, createdAt: u.createdAt,
    // premium (from publicUser) is EFFECTIVE premium. These say why:
    premiumPaid: !!u.premium,
    premiumFree: premiumFreeForGirls(u) && !u.premium,
    profileComplete: profileComplete(u),
    deletionRequest: (() => { const r = pendingDeletion(u.id);
      return r ? { id: r.id, status: r.status, requestedAt: r.requestedAt } : null; })(),
    deletionDeclinedAt: u.deletionDeclinedAt || null
  });
}
const findUser = (uid) => db.users.find((u) => u.id === uid);
const isBlockedEither = (a, b) => db.blocks.some((x) =>
  (x.blocker === a && x.blocked === b) || (x.blocker === b && x.blocked === a));
function liked(a, b) {
  return db.swipes.some((s) => s.from === a && s.to === b && (s.action === 'like' || s.action === 'super'));
}
const isMatch = (a, b) => liked(a, b) && liked(b, a);

// login lockout: 5 failures -> 15 minutes (in-memory)
const loginFails = new Map();
function loginLocked(key) {
  const r = loginFails.get(key);
  return r && r.until > Date.now();
}
function loginFailed(key) {
  const r = loginFails.get(key) || { count: 0, until: 0 };
  r.count += 1;
  if (r.count >= 5) { r.until = Date.now() + 15 * 60 * 1000; r.count = 0; }
  loginFails.set(key, r);
}

// password reset: no email sending yet, so admin generates a one-time code
// and tells the member. Only the code hash is stored; code expires in 30 min.
const resetRequestFails = new Map();
function resetRateLimited(key) {
  const nowMs = Date.now();
  const arr = (resetRequestFails.get(key) || []).filter((t) => nowMs - t < 60 * 60 * 1000);
  resetRequestFails.set(key, arr);
  return arr.length >= 5;
}
function resetRequested(key) {
  const arr = resetRequestFails.get(key) || [];
  arr.push(Date.now());
  resetRequestFails.set(key, arr);
}
function hashResetCode(code, salt) {
  return crypto.createHash('sha256').update(salt + ':' + String(code)).digest('hex');
}
function revokeSessions(userId, keepToken) {
  for (const t of Object.keys(db.sessions)) {
    if (db.sessions[t] === userId && t !== keepToken) delete db.sessions[t];
  }
}
function setUserPassword(u, password) {
  const made = makePassword(String(password));
  u.salt = made.salt;
  u.passHash = made.hash;
  u.passwordChangedAt = now();
}

// admin sessions (in-memory; admin logs in again after a restart)
const adminSessions = new Set();

// ---------- http plumbing ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function authUser(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return null;
  const uid = db.sessions[token];
  return uid ? findUser(uid) || null : null;
}
function authAdmin(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  return !!token && adminSessions.has(token);
}
function requireApproved(res, user) {
  if (!user) { sendJson(res, 401, { error: 'Please log in.' }); return false; }
  if (user.verifyStatus !== 'approved') {
    sendJson(res, 403, {
      error: user.verifyStatus === 'pending'
        ? 'Verification pending. Our team is checking your photos.'
        : 'Selfie verification is compulsory before you can swipe or chat.',
      verifyStatus: user.verifyStatus
    });
    return false;
  }
  return true;
}
function validPhoto(v) {
  return typeof v === 'string' && v.length > 100 && v.length < 4 * 1024 * 1024 &&
    /^data:image\/(jpeg|jpg|png|webp);base64,/.test(v);
}

// ---------- legal pages ----------
const LEGAL = {
  terms: ['Terms of Service', `
<p><strong>Kujilimasthu</strong> (kujilimasthu.com) — “No Fake, Only Real Love” — is an online dating platform for adults.</p>
<h2>1. 18+ only</h2><p>You must be at least 18 years old to create an account. Accounts of minors will be removed.</p>
<h2>2. Real profiles only</h2><p>Fake profiles are banned. Your profile photo must be a clear, recent photo of you alone. Cartoons, AI faces, screenshots, stock or celebrity photos, and group photos are not accepted. Every member must complete selfie verification: a profile photo plus a live selfie in a random pose we give you. Our team checks both photos by hand; only approved members can view profiles or appear to others; liking and chatting also need Premium (free for approved women members — see section 5). Changing your profile photo requires re-verification.</p>
<h2>3. Community rules</h2><p>No harassment, hate speech, threats, spam, scams, solicitation, or sexually explicit content involving anyone who has not consented. Do not ask other members for money. We may warn, suspend, or permanently remove accounts that break these rules, with or without notice.</p>
<h2>4. Safety</h2><p>You are responsible for your interactions. Meet in public places, tell a friend, and never share financial details. Use Report and Block in the app for any member who makes you uncomfortable.</p>
<h2>5. Free and Premium</h2><p>Joining and verification are free. Free members can view profiles and pass, but cannot like, see who liked them, or chat. <strong>Kujilimasthu Premium is a one-time payment of ₹49</strong> — not monthly, with no auto-renewal and no separate charges for photos, requests or chat. Premium unlocks everything: like and super-like, see who liked you, chat with your matches, and unlimited swipes. <strong>Women members get Premium free</strong> automatically once their verification is approved. Premium does not guarantee matches. See the Refund &amp; Cancellation Policy.</p>
<h2>6. Your content</h2><p>You keep ownership of your photos and messages and give us permission to display them inside the service so it can work. Verification selfies are private, are never shown on your profile, and are visible only to our verification team.</p>
<h2>7. Liability</h2><p>The service is provided “as is”. To the extent permitted by Indian law, we are not liable for the conduct of members or for indirect losses.</p>
<h2>8. Law</h2><p>These terms are governed by the laws of India. Questions: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>`],
  privacy: ['Privacy Policy', `
<p>This policy explains what Kujilimasthu (kujilimasthu.com) collects and why, in line with India’s Digital Personal Data Protection Act, 2023. By creating an account you consent to this processing; you may withdraw consent by deleting your account.</p>
<h2>What we collect</h2><p>Account details (name, email, age, gender, who you are looking for, city, bio, interests, profile prompts and lifestyle answers you choose to add); your profile photo; your verification selfie and pose (private, never shown on your profile); swipes, matches, messages, reports and blocks; premium status.</p>
<h2>Why</h2><p>To run the service: verify you are real, show compatible profiles, enable matches and chat, keep members safe, process premium, and respond to grievances.</p>
<h2>Sharing</h2><p>Your profile (name, age, city, bio, interests, profile photo) is visible to approved members. Women members may switch on “Hide my photo” in Profile: then only members they have matched with can see their profile photo, and everyone else sees a hidden placeholder instead. We do not sell personal data. We share data only with service providers needed to run the app (hosting, email, payments) and where required by law.</p>
<h2>Retention &amp; your rights</h2><p>We keep your data while your account exists. You may request account deletion in Profile (Delete account) — our team reviews and accepts or declines it — or request access, correction, or deletion of your data by writing to <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> from your registered email. Deletion requests are actioned within 30 days, subject to legal retention duties.</p>
<h2>Security</h2><p>Passwords are stored hashed, never in plain text. Verification selfies are restricted to the verification team. No system is perfectly secure; report concerns to us immediately.</p>
<h2>Children</h2><p>The service is strictly 18+. We do not knowingly collect data from minors.</p>`],
  refund: ['Refund & Cancellation Policy', `
<p><strong>Kujilimasthu Premium is a one-time payment of ₹49.</strong> It is not a subscription: there is no monthly charge and no auto-renewal, and there are no separate charges for seeing photos, sending requests, seeing who liked you, or chatting. Women members get Premium free automatically once verified, so they never need to pay.</p>
<h2>Cancellation</h2><p>Because Premium is one-time, there is no subscription to cancel and nothing will be charged again. If you want Premium removed from your account, write to <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and we will remove it; removing Premium does not by itself create a refund.</p>
<h2>Refunds</h2><p>If you paid but Premium was not activated, or you paid twice by mistake, write to us within 7 days and we will refund the extra or unactivated amount to the original payment method within 7–10 business days after verification. Refunds are not given after Premium has been activated and used, for lack of matches, or for accounts removed for breaking our Terms.</p>
<h2>Contact</h2><p><a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>`],
  grievance: ['Grievance Officer', `
<p>For complaints about content, safety, privacy, payments, or any other concern, contact our Grievance Officer:</p>
<p><strong>Email:</strong> <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a><br>
<strong>Service:</strong> Kujilimasthu — kujilimasthu.com</p>
<p>We acknowledge grievances within <strong>24 hours</strong> and aim to resolve them within <strong>15 days</strong>, in line with India’s IT Rules, 2021. Please include your registered email, the profile or content concerned, and screenshots if available. For urgent safety issues, also use Report / Block inside the app.</p>`]
};
function legalPage(key) {
  const [title, body] = LEGAL[key];
  const tabs = Object.keys(LEGAL).map((k) =>
    `<a href="/${k}"${k === key ? ' class="on"' : ''}>${LEGAL[k][0]}</a>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#ffffff">
<title>${title} - Kujilimasthu</title>
<style>body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#fff7f9;color:#2b1220;line-height:1.6}
main{max-width:720px;margin:0 auto;padding:24px 20px 60px}h1{font-size:28px}h2{font-size:19px;margin-top:26px;color:#ad1457}
a{color:#ad1457}nav{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}nav a{padding:8px 14px;border:1px solid #f3d3de;border-radius:999px;text-decoration:none;color:#2b1220;font-size:14px;background:#fff}
nav a.on{background:#d81b60;border-color:#d81b60;color:#fff}.brand{display:flex;align-items:center;gap:12px}.brand img{width:48px;height:48px;border-radius:12px}</style></head>
<body><main><div class="brand"><img src="/logo.webp" alt="Kujilimasthu logo"><div><strong>kujilimasthu</strong><br><small>No Fake, Only Real Love</small></div></div>
<nav>${tabs}</nav><h1>${title}</h1>${body}
<p style="margin-top:40px"><a href="/">← Back to Kujilimasthu</a></p></main></body></html>`;
}

// ---------- API ----------
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const body = (method === 'POST' || method === 'PUT') ? await readBody(req) : {};
  const user = authUser(req);

  if (p === '/api/register' && method === 'POST') {
    const { name, email, password, age, gender, seeking, city, bio, interests, prompts, lookingFor, lifestyle, acceptTerms, confirm18 } = body;
    if (!name || !email || !password) return sendJson(res, 400, { error: 'Name, email and password are required.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email))) return sendJson(res, 400, { error: 'Please enter a valid email.' });
    if (String(password).length < 8) return sendJson(res, 400, { error: 'Password must be at least 8 characters.' });
    const ageNum = Number(age);
    if (!Number.isFinite(ageNum) || ageNum < 18) return sendJson(res, 400, { error: 'Kujilimasthu is 18+ only.' });
    if (ageNum > 99) return sendJson(res, 400, { error: 'Please enter a valid age.' });
    if (!confirm18) return sendJson(res, 400, { error: 'Please confirm you are 18 or older.' });
    if (!acceptTerms) return sendJson(res, 400, { error: 'Please accept the Terms of Service and Privacy Policy to join.' });
    const em = String(email).trim().toLowerCase();
    if (db.users.some((u) => u.email === em)) return sendJson(res, 409, { error: 'An account with this email already exists. Please log in.' });
    const { salt, hash } = makePassword(String(password));
    const u = {
      id: id(), name: String(name).trim().slice(0, 60), email: em, salt, passHash: hash,
      age: ageNum, gender: ['woman', 'man', 'other'].includes(gender) ? gender : 'other',
      seeking: ['woman', 'man', 'everyone'].includes(seeking) ? seeking : 'everyone',
      city: String(city || '').trim().slice(0, 60), bio: String(bio || '').trim().slice(0, 300),
      interests: cleanInterests(interests),
      prompts: cleanPrompts(prompts),
      lookingFor: LOOKING_FOR.includes(lookingFor) ? lookingFor : '',
      lifestyle: cleanLifestyle(lifestyle),
      photo: null, selfie: null, pose: null, verifyStatus: 'unverified', rejectReason: null,
      premium: false, premiumRequest: false, hidePhoto: false, acceptTermsAt: now(), createdAt: now()
    };
    db.users.push(u);
    const token = id() + id();
    db.sessions[token] = u.id;
    saveDb();
    return sendJson(res, 201, { token, user: meUser(u) });
  }

  if (p === '/api/login' && method === 'POST') {
    const em = String(body.email || '').trim().toLowerCase();
    if (loginLocked(em)) return sendJson(res, 429, { error: 'Too many wrong attempts. Try again in 15 minutes.' });
    const u = db.users.find((x) => x.email === em);
    if (!u || !checkPassword(String(body.password || ''), u.salt, u.passHash)) {
      loginFailed(em);
      return sendJson(res, 401, { error: 'Wrong email or password.' });
    }
    loginFails.delete(em);
    const token = id() + id();
    db.sessions[token] = u.id;
    saveDb();
    return sendJson(res, 200, { token, user: meUser(u) });
  }

  if (p === '/api/logout' && method === 'POST') {
    const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) delete db.sessions[h.slice(7)];
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/password/forgot' && method === 'POST') {
    const em = String(body.email || '').trim().toLowerCase();
    const generic = { ok: true, message: 'If an account exists for this email, our team can give you a reset code. Please contact support@kujilimasthu.com from your registered email and mention you requested a password reset.' };
    if (!em || resetRateLimited(em)) return sendJson(res, 200, generic);
    resetRequested(em);
    const u = db.users.find((x) => x.email === em);
    if (u) {
      const existing = db.passwordResets.find((r) => r.userId === u.id && !r.usedAt && !r.codeHash &&
        Date.now() - new Date(r.createdAt).getTime() < 60 * 60 * 1000);
      if (!existing) {
        db.passwordResets.push({ id: id(), userId: u.id, createdAt: now(), codeHash: null, salt: null,
          expiresAt: null, attempts: 0, usedAt: null, generatedAt: null });
        saveDb();
      }
    }
    return sendJson(res, 200, generic);
  }

  if (p === '/api/password/reset' && method === 'POST') {
    const em = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').trim();
    if (String(body.newPassword || '').length < 8) return sendJson(res, 400, { error: 'New password must be at least 8 characters.' });
    const u = db.users.find((x) => x.email === em);
    const invalid = () => sendJson(res, 400, { error: 'Invalid or expired reset code. Please ask our team for a new code.' });
    if (!u || !/^\d{6}$/.test(code)) return invalid();
    const r = db.passwordResets.filter((x) => x.userId === u.id && !x.usedAt && x.codeHash)
      .sort((a, b) => new Date(b.generatedAt) - new Date(a.generatedAt))[0];
    if (!r || new Date(r.expiresAt).getTime() < Date.now() || r.attempts >= 5) return invalid();
    if (!safeEqual(hashResetCode(code, r.salt), r.codeHash)) {
      r.attempts += 1;
      saveDb();
      return invalid();
    }
    r.usedAt = now();
    setUserPassword(u, body.newPassword);
    revokeSessions(u.id, null);
    loginFails.delete(em);
    saveDb();
    return sendJson(res, 200, { ok: true, message: 'Password reset done. Please log in with your new password.' });
  }

  if (p === '/api/password/change' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    if (!checkPassword(String(body.currentPassword || ''), user.salt, user.passHash)) {
      return sendJson(res, 401, { error: 'Current password is wrong.' });
    }
    if (String(body.newPassword || '').length < 8) return sendJson(res, 400, { error: 'New password must be at least 8 characters.' });
    if (String(body.newPassword) === String(body.currentPassword)) return sendJson(res, 400, { error: 'New password must be different from current password.' });
    const h = req.headers.authorization || '';
    const keep = h.startsWith('Bearer ') ? h.slice(7) : null;
    setUserPassword(user, body.newPassword);
    revokeSessions(user.id, keep);
    saveDb();
    return sendJson(res, 200, { ok: true, message: 'Password changed. Other devices have been logged out.' });
  }

  if (p === '/api/me' && method === 'GET') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    return sendJson(res, 200, { user: meUser(user) });
  }

  if (p === '/api/profile' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    // Email is LOCKED to the account: it is the login + verification identity
    // and can never be changed here (server-enforced, not just disabled UI).
    if (body.email !== undefined && String(body.email).trim().toLowerCase() !== user.email) {
      return sendJson(res, 400, { error: 'Your email is locked and cannot be changed. Contact support@kujilimasthu.com if you need help.' });
    }
    if (body.name !== undefined) {
      const nm = String(body.name).trim().slice(0, 60);
      if (!nm) return sendJson(res, 400, { error: 'Name cannot be empty.' });
      user.name = nm;
    }
    if (body.age !== undefined) {
      const ageNum = Number(body.age);
      if (!Number.isFinite(ageNum) || ageNum < 18 || ageNum > 99) {
        return sendJson(res, 400, { error: 'Age must be between 18 and 99 (18+ only).' });
      }
      user.age = ageNum;
    }
    if (body.city !== undefined) user.city = String(body.city).trim().slice(0, 60);
    if (body.bio !== undefined) user.bio = String(body.bio).trim().slice(0, 300);
    if (body.interests !== undefined) user.interests = cleanInterests(body.interests);
    if (body.prompts !== undefined) user.prompts = cleanPrompts(body.prompts);
    if (body.lookingFor !== undefined) {
      user.lookingFor = LOOKING_FOR.includes(body.lookingFor) ? body.lookingFor : '';
    }
    if (body.lifestyle !== undefined) user.lifestyle = cleanLifestyle(body.lifestyle);
    if (['woman', 'man', 'everyone'].includes(body.seeking)) user.seeking = body.seeking;
    if (body.hidePhoto !== undefined) {
      if (typeof body.hidePhoto !== 'boolean') return sendJson(res, 400, { error: 'hidePhoto must be true or false.' });
      // Product rule: the hide-my-photo option is for women members.
      // Turning it off is always allowed (also clears any legacy value).
      if (body.hidePhoto && user.gender !== 'woman') {
        return sendJson(res, 403, { error: 'Hide my photo is available for women members.' });
      }
      user.hidePhoto = body.hidePhoto;
    }
    saveDb();
    return sendJson(res, 200, { user: meUser(user) });
  }

  // ----- verification -----
  if (p === '/api/verification/start' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    user.pose = POSES[crypto.randomInt(POSES.length)];
    saveDb();
    return sendJson(res, 200, { pose: user.pose });
  }
  if (p === '/api/verification/submit' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    if (!user.pose) return sendJson(res, 400, { error: 'Start verification first to get your pose.' });
    if (!validPhoto(body.photo)) return sendJson(res, 400, { error: 'Please upload a clear profile photo of only you.' });
    if (!validPhoto(body.selfie)) return sendJson(res, 400, { error: 'Please upload your pose selfie.' });
    // Same photo cannot be reused on another account.
    const reused = db.users.some((u) => u.id !== user.id && u.photo && u.photo === body.photo);
    if (reused) return sendJson(res, 400, { error: 'This photo is already used on another account.' });
    user.photo = body.photo;
    user.selfie = body.selfie;
    user.verifyStatus = 'pending';
    user.rejectReason = null;
    user.submittedAt = now();
    saveDb();
    return sendJson(res, 200, { user: meUser(user), message: 'Verification pending. Our team checks both photos by hand.' });
  }

  // ----- deck & swipes -----
  if (p === '/api/deck' && method === 'GET') {
    if (!requireApproved(res, user)) return;
    const swiped = new Set(db.swipes.filter((s) => s.from === user.id).map((s) => s.to));
    const deck = db.users.filter((u) =>
      u.id !== user.id &&
      u.verifyStatus === 'approved' && u.photo &&
      !swiped.has(u.id) && !isBlockedEither(user.id, u.id) &&
      (user.seeking === 'everyone' || u.gender === user.seeking) &&
      (u.seeking === 'everyone' || u.seeking === user.gender)
    ).map((u) => publicUser(u, user.id));
    return sendJson(res, 200, { deck });
  }

  if (p === '/api/swipe' && method === 'POST') {
    if (!requireApproved(res, user)) return;
    const { toId, action } = body;
    if (!['like', 'pass', 'super'].includes(action)) return sendJson(res, 400, { error: 'Invalid action.' });
    const target = findUser(toId);
    if (!target || target.id === user.id || target.verifyStatus !== 'approved' || isBlockedEither(user.id, target.id)) {
      return sendJson(res, 404, { error: 'Profile not available.' });
    }
    // Free members may view profiles and pass only. Sending a request
    // (like / super-like) is Premium. No daily cap: viewing/passing is
    // unlimited for free, and Premium swiping is unlimited too.
    if (action !== 'pass' && !requirePremium(res, user)) return;
    db.swipes = db.swipes.filter((s) => !(s.from === user.id && s.to === target.id));
    db.swipes.push({ from: user.id, to: target.id, action, at: now() });
    saveDb();
    const matched = (action === 'like' || action === 'super') && liked(target.id, user.id);
    return sendJson(res, 200, { ok: true, matched, match: matched ? publicUser(target, user.id) : null });
  }

  if (p === '/api/matches' && method === 'GET') {
    if (!requireApproved(res, user)) return;
    const matches = db.users.filter((u) =>
      u.id !== user.id && u.verifyStatus === 'approved' &&
      isMatch(user.id, u.id) && !isBlockedEither(user.id, u.id)
    ).map((u) => {
      const msgs = db.messages.filter((m) =>
        (m.from === user.id && m.to === u.id) || (m.from === u.id && m.to === user.id));
      const last = msgs[msgs.length - 1] || null;
      return Object.assign(publicUser(u, user.id), { lastMessage: last ? { text: last.text, at: last.at, mine: last.from === user.id } : null });
    });
    return sendJson(res, 200, { matches });
  }

  const msgMatch = p.match(/^\/api\/messages\/([a-f0-9]+)$/);
  if (msgMatch && (method === 'GET' || method === 'POST')) {
    if (!requireApproved(res, user)) return;
    const other = findUser(msgMatch[1]);
    if (!other || !isMatch(user.id, other.id) || isBlockedEither(user.id, other.id)) {
      return sendJson(res, 403, { error: 'You can only chat with your matches.' });
    }
    // Chat (reading and sending) is Premium. Existing matches are kept for
    // free members — the match still shows in /api/matches — but opening or
    // sending chat needs Premium (one-time ₹49, free for approved women).
    if (!requirePremium(res, user)) return;
    if (method === 'GET') {
      const messages = db.messages.filter((m) =>
        (m.from === user.id && m.to === other.id) || (m.from === other.id && m.to === user.id));
      return sendJson(res, 200, { messages, with: publicUser(other, user.id) });
    }
    const text = String(body.text || '').trim().slice(0, 1000);
    if (!text) return sendJson(res, 400, { error: 'Message is empty.' });
    const m = { id: id(), from: user.id, to: other.id, text, at: now() };
    db.messages.push(m);
    saveDb();
    return sendJson(res, 201, { message: m });
  }

  if (p === '/api/likes' && method === 'GET') {
    if (!requireApproved(res, user)) return;
    const likers = db.users.filter((u) =>
      u.id !== user.id && u.verifyStatus === 'approved' &&
      liked(u.id, user.id) && !isBlockedEither(user.id, u.id));
    if (!effectivePremium(user)) {
      return sendJson(res, 200, { count: likers.length, likes: [], premiumRequired: true });
    }
    return sendJson(res, 200, { count: likers.length, likes: likers.map((u) => publicUser(u, user.id)), premiumRequired: false });
  }

  if (p === '/api/report' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    const target = findUser(body.userId);
    if (!target) return sendJson(res, 404, { error: 'Profile not found.' });
    db.reports.push({ id: id(), reporter: user.id, reported: target.id, reason: String(body.reason || '').slice(0, 500), at: now() });
    saveDb();
    return sendJson(res, 200, { ok: true, message: 'Thanks. Our team will review this profile.' });
  }
  if (p === '/api/block' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    const target = findUser(body.userId);
    if (!target || target.id === user.id) return sendJson(res, 404, { error: 'Profile not found.' });
    if (!db.blocks.some((b) => b.blocker === user.id && b.blocked === target.id)) {
      db.blocks.push({ blocker: user.id, blocked: target.id, at: now() });
    }
    saveDb();
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/unblock' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    db.blocks = db.blocks.filter((b) => !(b.blocker === user.id && b.blocked === body.userId));
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  // ----- delete account request -----
  // No email-sending infra yet: the request is recorded server-side for the
  // admin queue, and the member also gets a ready mailto: draft to support.
  if (p === '/api/account/delete-request' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    if (body.confirm !== true) {
      return sendJson(res, 400, { error: 'Please confirm you really want to delete your account.' });
    }
    let r = pendingDeletion(user.id);
    if (!r) {
      r = { id: id(), userId: user.id, requestedAt: now(), status: 'pending' };
      db.deletionRequests.push(r);
      user.deletionDeclinedAt = null;
      saveDb();
    }
    const subject = 'Delete my Kujilimasthu account';
    const text = `Hello Kujilimasthu team,\n\nPlease delete my account.\nName: ${user.name}\nRegistered email: ${user.email}\n\nI understand my profile, matches and chats will be removed.`;
    return sendJson(res, 200, {
      ok: true,
      deletionRequest: { id: r.id, status: r.status, requestedAt: r.requestedAt },
      supportEmail: SUPPORT_EMAIL,
      mailto: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`,
      message: 'Delete request received. Our team will review it in Admin and accept or decline it. You can also email support@kujilimasthu.com from your registered email. You may cancel this request anytime before it is accepted.'
    });
  }
  if (p === '/api/account/delete-request/cancel' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    const r = pendingDeletion(user.id);
    if (r) { r.status = 'cancelled'; r.cancelledAt = now(); saveDb(); }
    return sendJson(res, 200, { ok: true, message: 'Delete request cancelled. Your account stays active.' });
  }

  // ----- premium -----
  if (p === '/api/premium/config' && method === 'GET') {
    return sendJson(res, 200, {
      amountPaise: 4900, currency: 'INR', label: '₹49 one-time', billing: 'one-time',
      razorpayConfigured: !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
      razorpayKeyId: process.env.RAZORPAY_KEY_ID || null,
      upi: {
        id: UPI_ID, amount: 49, payLink: UPI_PAY_LINK, qr: '/upi-qr.svg',
        supportEmail: SUPPORT_EMAIL
      },
      note: `Premium is one-time ₹49 (no monthly or auto-renew charge, no separate charges for photo, requests or chat; women get Premium FREE). Pay ₹49 by UPI to ${UPI_ID}, email the payment screenshot to ${SUPPORT_EMAIL}, then request Premium. Our team will verify and activate it.`
    });
  }
  if (p === '/api/premium/request' && method === 'POST') {
    if (!user) return sendJson(res, 401, { error: 'Please log in.' });
    if (effectivePremium(user)) {
      return sendJson(res, 200, { ok: true, alreadyPremium: true, message: premiumFreeForGirls(user) && !user.premium
        ? 'Premium FREE for women is already active on your account. No payment needed.'
        : 'Premium is already active on your account. One-time ₹49 — no monthly charge.' });
    }
    user.premiumRequest = true;
    user.premiumRequestedAt = now();
    saveDb();
    return sendJson(res, 200, { ok: true, message: `Premium requested ✅ If you have paid the one-time ₹49 by UPI to ${UPI_ID}, email the payment screenshot to ${SUPPORT_EMAIL} from ${user.email}. We will verify it and activate Premium.` });
  }

  // ----- admin -----
  if (p === '/api/admin/login' && method === 'POST') {
    if (loginLocked('admin:' + body.username)) return sendJson(res, 429, { error: 'Too many wrong attempts. Try again in 15 minutes.' });
    if (!safeEqual(body.username || '', ADMIN_USER) || !safeEqual(body.password || '', ADMIN_PASS)) {
      loginFailed('admin:' + body.username);
      return sendJson(res, 401, { error: 'Wrong admin username or password.' });
    }
    const token = id() + id();
    adminSessions.add(token);
    return sendJson(res, 200, { token });
  }
  if (p.startsWith('/api/admin/')) {
    if (!authAdmin(req)) return sendJson(res, 401, { error: 'Admin login required.' });
    if (p === '/api/admin/queue' && method === 'GET') {
      const queue = db.users.filter((u) => u.verifyStatus === 'pending').map((u) => ({
        id: u.id, name: u.name, email: u.email, age: u.age, gender: u.gender, city: u.city,
        photo: u.photo, selfie: u.selfie, pose: u.pose, submittedAt: u.submittedAt || null
      }));
      return sendJson(res, 200, { queue });
    }
    if (p === '/api/admin/verify' && method === 'POST') {
      const u = findUser(body.userId);
      if (!u) return sendJson(res, 404, { error: 'User not found.' });
      if (body.decision === 'approve') {
        u.verifyStatus = 'approved'; u.rejectReason = null;
      } else if (body.decision === 'reject') {
        u.verifyStatus = 'rejected';
        u.rejectReason = String(body.reason || 'Photos did not match our verification rules. Please retake with a clear real photo and the correct pose.').slice(0, 300);
      } else return sendJson(res, 400, { error: 'Decision must be approve or reject.' });
      saveDb();
      return sendJson(res, 200, { ok: true, userId: u.id, verifyStatus: u.verifyStatus });
    }
    if (p === '/api/admin/users' && method === 'GET') {
      // Admin always sees the real photo, even when the member hides it
      // from non-matches (verification/safety checks need it).
      const users = db.users.map((u) => ({
        id: u.id, name: u.name, email: u.email, age: u.age, gender: u.gender, city: u.city,
        photo: u.photo || null, hidePhoto: !!u.hidePhoto,
        verifyStatus: u.verifyStatus, premium: !!u.premium,
        premiumFree: premiumFreeForGirls(u) && !u.premium, effectivePremium: effectivePremium(u),
        premiumRequest: !!u.premiumRequest,
        createdAt: u.createdAt
      }));
      return sendJson(res, 200, { users });
    }
    if (p === '/api/admin/premium' && method === 'POST') {
      const u = findUser(body.userId);
      if (!u) return sendJson(res, 404, { error: 'User not found.' });
      u.premium = !!body.premium;
      if (u.premium) u.premiumRequest = false;
      saveDb();
      return sendJson(res, 200, { ok: true, userId: u.id, premium: u.premium });
    }
    if (p === '/api/admin/password-resets' && method === 'GET') {
      const resets = db.passwordResets
        .filter((r) => !r.usedAt && Date.now() - new Date(r.createdAt).getTime() < 24 * 60 * 60 * 1000)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .map((r) => {
          const u = findUser(r.userId) || {};
          return { id: r.id, userId: r.userId, name: u.name || '', email: u.email || '',
            createdAt: r.createdAt, generatedAt: r.generatedAt, expiresAt: r.expiresAt,
            hasCode: !!r.codeHash, attempts: r.attempts || 0 };
        });
      return sendJson(res, 200, { resets });
    }
    if (p === '/api/admin/password-reset-code' && method === 'POST') {
      const u = findUser(body.userId);
      if (!u) return sendJson(res, 404, { error: 'User not found.' });
      // Invalidate any earlier unused codes for this member.
      for (const old of db.passwordResets) if (old.userId === u.id && !old.usedAt) old.usedAt = now();
      const code = String(crypto.randomInt(100000, 1000000));
      const salt = crypto.randomBytes(16).toString('hex');
      const r = { id: id(), userId: u.id, createdAt: now(), generatedAt: now(),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
        codeHash: hashResetCode(code, salt), salt, attempts: 0, usedAt: null };
      db.passwordResets.push(r);
      saveDb();
      // Code returned once to authenticated admin only; never stored in plain text.
      return sendJson(res, 200, { ok: true, userId: u.id, name: u.name, email: u.email, code, expiresAt: r.expiresAt });
    }
    if (p === '/api/admin/deletion-requests' && method === 'GET') {
      const requests = db.deletionRequests
        .filter((r) => r.status === 'pending')
        .sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt))
        .map((r) => {
          const u = findUser(r.userId) || {};
          return { id: r.id, userId: r.userId, name: u.name || '', email: u.email || '',
            age: u.age || null, gender: u.gender || '', city: u.city || '',
            photo: u.photo || null, verifyStatus: u.verifyStatus || '',
            requestedAt: r.requestedAt, status: r.status };
        });
      return sendJson(res, 200, { requests });
    }
    if (p === '/api/admin/deletion-request' && method === 'POST') {
      const r = db.deletionRequests.find((x) => x.id === body.requestId && x.status === 'pending') ||
        db.deletionRequests.find((x) => x.userId === body.userId && x.status === 'pending');
      if (!r) return sendJson(res, 404, { error: 'Deletion request not found.' });
      const u = findUser(r.userId);
      if (body.decision === 'decline') {
        r.status = 'declined'; r.decidedAt = now();
        if (u) u.deletionDeclinedAt = now();
        saveDb();
        return sendJson(res, 200, { ok: true, decision: 'decline', userId: r.userId });
      }
      if (body.decision !== 'accept') return sendJson(res, 400, { error: 'Decision must be accept or decline.' });
      // Accept: delete account + sessions + likes/matches/messages (+ blocks,
      // reports, resets, requests). Backup files are never touched here.
      const uid = r.userId;
      db.users = db.users.filter((x) => x.id !== uid);
      db.swipes = db.swipes.filter((x) => x.from !== uid && x.to !== uid);
      db.messages = db.messages.filter((m) => m.from !== uid && m.to !== uid);
      db.blocks = db.blocks.filter((x) => x.blocker !== uid && x.blocked !== uid);
      db.reports = db.reports.filter((x) => x.reporter !== uid && x.reported !== uid);
      db.passwordResets = db.passwordResets.filter((x) => x.userId !== uid);
      db.deletionRequests = db.deletionRequests.filter((x) => x.userId !== uid);
      for (const t of Object.keys(db.sessions)) if (db.sessions[t] === uid) delete db.sessions[t];
      saveDb();
      return sendJson(res, 200, { ok: true, decision: 'accept', userId: uid });
    }
    if (p === '/api/admin/reports' && method === 'GET') {
      const reports = db.reports.map((r) => Object.assign({}, r, {
        reporterName: (findUser(r.reporter) || {}).name || r.reporter,
        reportedName: (findUser(r.reported) || {}).name || r.reported
      }));
      return sendJson(res, 200, { reports });
    }
    if (p === '/api/admin/remove' && method === 'POST') {
      const u = findUser(body.userId);
      if (!u) return sendJson(res, 404, { error: 'User not found.' });
      db.users = db.users.filter((x) => x.id !== u.id);
      db.swipes = db.swipes.filter((s) => s.from !== u.id && s.to !== u.id);
      db.messages = db.messages.filter((m) => m.from !== u.id && m.to !== u.id);
      db.passwordResets = db.passwordResets.filter((r) => r.userId !== u.id);
      db.blocks = db.blocks.filter((x) => x.blocker !== u.id && x.blocked !== u.id);
      db.reports = db.reports.filter((x) => x.reporter !== u.id && x.reported !== u.id);
      db.deletionRequests = db.deletionRequests.filter((x) => x.userId !== u.id);
      for (const t of Object.keys(db.sessions)) if (db.sessions[t] === u.id) delete db.sessions[t];
      saveDb();
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Not found.' });
}

// ---------- static + routing ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.json': 'application/json'
};
function serveStatic(req, res, url) {
  let file = url.pathname === '/' || url.pathname === '/admin' ? '/index.html' : url.pathname;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR)) { sendHtml(res, 403, 'Forbidden'); return; }
  fs.readFile(full, (err, data) => {
    if (err) {
      // SPA fallback for unknown non-file routes
      if (!path.extname(file)) {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
          if (e2) return sendHtml(res, 404, 'Not found');
          res.writeHead(200, { 'Content-Type': MIME['.html'] });
          res.end(html);
        });
      } else sendHtml(res, 404, 'Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': file === '/index.html' ? 'no-cache' : 'public, max-age=86400'
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true, app: 'kujilimasthu', lastBackup: lastBackupFile });
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const legalKey = url.pathname.slice(1);
    if (LEGAL[legalKey]) return sendHtml(res, 200, legalPage(legalKey));
    return serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong. Please try again.' });
  }
});

server.listen(PORT, () => {
  console.log(`Kujilimasthu listening on port ${PORT}`);
  if (ADMIN_PASS === 'change-me') console.warn('WARNING: ADMIN_PASS is still the default "change-me". Set ADMIN_USER / ADMIN_PASS env vars before going live.');
});

module.exports = server;
