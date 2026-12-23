# Kujilimasthu — Standalone Dating App

**No Fake, Only Real Love** · kujilimasthu.com · 18+ only

A complete, deployable version of the Kujilimasthu dating app for **free hosting
(Render free tier)**. Unlike the Muse Space link, this runs on its own server,
so anyone can open kujilimasthu.com and join — no Muse account needed.

## Features

- Universal English UI, mobile-first, PWA-style (manifest + service worker,
  add-to-home-screen on iPhone/Android), Infinity Hearts logo everywhere
- **Landing page first**: logged-out visitors see a landing page (hero photo
  `public/hero.webp`, how-it-works, a clear Free vs Premium ₹49 one-time vs
  Women Premium FREE comparison table, why-best points, women photo-hide,
  safety, FAQ) — registration/login forms appear only after tapping
  Register Now / Login, with a back-to-home link. Logged-in members go
  straight into the app.
- Account create / login (hashed passwords, 5-attempt lockout), reset-password only in Profile Account security, and forgot-password reset: member requests a reset, admin generates a one-time 6-digit code (30-minute expiry, hash-only storage) in `/admin` and tells the member after checking they wrote from their registered email (no email sending yet)
- **Mandatory verification**: upload a real profile photo + a live selfie in a
  random pose → status *pending* → **admin manually approves/rejects** with a
  reason the member sees. Only approved members can view profiles or appear
  in anyone's deck; liking/chatting additionally need Premium (below). Changing the profile photo requires re-verification. The same
  photo cannot be reused on another account. Selfies are private (admin only,
  never on the profile or in the deck API).
- Swipe deck (drag or Pass / ⭐ Super / ❤️ Like), mutual match celebration,
  matches list, chat with matches only (5s polling). **Free members can only
  view profiles and pass** (server-enforced: like/super-like and chat return
  403 `premiumRequired`); existing matches are kept but chat needs Premium.
- **Hide my photo (women)**: a Profile toggle (default off, change anytime).
  When on, the server never sends her real photo to non-matches — deck and
  who-liked-you show a 🔒 hidden placeholder (`photo: null, photoHidden: true`
  in the API, so there is nothing to un-blur client-side). Matches, chat, the
  member herself, and Admin still see the real photo. Blocking/unmatching
  hides it again automatically. Old data files without the field read as off.
- **Premium = one-time ₹49, everything unlocked** (like/super-like, see who
  liked you — free members see the count only — chat with matches, unlimited
  swipes). No monthly/auto-renew charge, no separate per-feature charges.
  **Women get Premium FREE automatically** once verification is approved
  (`effectivePremium()` in `server.js`: paid/admin flag OR approved woman;
  `/api/me` exposes `premium` = effective, plus `premiumFree`/`premiumPaid`;
  Admin members list shows “⭐ Free (women) / auto-active”). No daily swipe cap.
- Premium request in-app; **admin activates manually** after payment (men).
  Payment is by UPI: the Premium card shows a QR code (`public/upi-qr.svg`,
  pre-generated, no external service), UPI ID `chinnuajesh@axl`, a
  `upi://pay?...&am=49` pay button, and instructions to email the payment
  screenshot to support@kujilimasthu.com. Razorpay is a placeholder (env
  keys) until a gateway that supports dating is approved and checkout is wired.
- Report + Block (blocked members disappear everywhere, chat closes)
- Legal pages: `/terms`, `/privacy`, `/refund`, `/grievance`
  (support@kujilimasthu.com, 24h acknowledgement / 15-day resolution).
  Signup requires 18+ confirmation + Terms/Privacy acceptance (server-enforced,
  acceptance time recorded).
- Admin panel at **`/admin`**: verification queue (photo vs pose selfie side by
  side), approve/reject, member list, give/remove Premium, reports, remove member.

## Tech

- Single Node.js app, **zero dependencies, no build step** (Node ≥ 18 built-ins:
  `http`, `crypto` scrypt password hashing, JSON file persistence)
- `server.js` — API + legal pages + static serving
- `public/index.html` — whole frontend (inline CSS/JS), `public/logo.webp`, `public/hero.webp`,
  `public/manifest.webmanifest`, `public/sw.js`
- `render.yaml` — Render Blueprint (free plan, health check `/health`)
- Persistence: one JSON file (`DATA_FILE`, default `./data.json`), photos stored
  as compressed data URLs inside it

## ⚠️ Important limitation — Render free tier disk is ephemeral

On Render's free plan the filesystem is **wiped on redeploy/restart**. That means
`data.json` — accounts, photos, matches, chats — **will be lost** when the
service restarts or you deploy an update. Also, free services **sleep after
~15 minutes idle**; the first visitor then waits ~1 minute for wake-up.

This is fine to launch, test with real members, and validate demand at ₹0.
**Before serious growth / taking real payments at scale, move to persistent
storage** (e.g. Render paid disk, or Postgres + object storage for photos) or a
small VPS (~₹400/month). The code isolates persistence in `loadDb`/`saveDb` in
`server.js`, so that migration is contained.

## Deploy on Render (free)

1. Push this folder to a GitHub repo (private is fine). **Do not commit
   `data.json` or real secrets** (`.gitignore` already excludes them).
2. render.com → sign up (GitHub login is easiest) → **New → Blueprint** →
   pick the repo. Render reads `render.yaml` automatically.
   (Or **New → Web Service**: runtime Node, build `npm install`,
   start `npm start`, plan **Free**.)
3. In **Environment**, set:
   - `ADMIN_USER` — your admin username (e.g. `rajesh`)
   - `ADMIN_PASS` — a strong password only you know (**change the default!**)
   - Leave `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` blank for now.
4. Deploy. You get a URL like `https://kujilimasthu.onrender.com`.
   Test: open it, create an account, submit verification, then open `/admin`
   and approve yourself.
5. **Custom domain**: Render service → Settings → Custom Domains → add
   `kujilimasthu.com` and `www.kujilimasthu.com`. Render shows the DNS records
   to set in GoDaddy (replace the current forwarding A records; **keep the
   ImprovMX MX/TXT records** so support@kujilimasthu.com keeps working).
   HTTPS is issued automatically.
6. Remove the GoDaddy domain forwarding to the Muse link once the domain
   points at Render.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `ADMIN_USER` | Yes | Admin panel username (default `admin`) |
| `ADMIN_PASS` | Yes | Admin panel password (default `change-me` — **must change**) |
| `DATA_FILE` | No | JSON data path (default `./data.json`; Railway: `/data/data.json`) |
| `BACKUP_DIR` | No | Backup folder (default: `backups/` next to `DATA_FILE`, i.e. `/data/backups` on Railway) |
| `BACKUP_KEEP` | No | Snapshots kept by rotation (default `14`) |
| `BACKUP_INTERVAL_MS` | No | Backup interval (default 24h) |

## Automatic backups

The server snapshots the data on **every startup** (so an update/redeploy
always preserves the pre-update data first) and then **daily**, into
`BACKUP_DIR` as `data-YYYY-MM-DD-HHMMSS.json` (UTC). Backup files are
**never overwritten** — each snapshot gets a unique name created with a
no-overwrite link — and rotation deletes only the oldest snapshots beyond
`BACKUP_KEEP` (default 14). On Railway, `DATA_FILE=/data/data.json` puts
backups on the persistent volume at `/data/backups`, so they survive
updates. `GET /health` reports the latest backup filename. To restore:
stop the service, copy the chosen backup over `data.json`, restart.
| `RAZORPAY_KEY_ID` | Later | Razorpay placeholder; blank = manual Premium |
| `RAZORPAY_KEY_SECRET` | Later | Never expose in frontend/chat |
| `PORT` | Auto | Provided by Render |

## Run locally

```bash
cd kujilimasthu-standalone
ADMIN_USER=rajesh ADMIN_PASS='your-strong-password' npm start
# open http://localhost:3000  (admin: http://localhost:3000/admin)
npm test   # full smoke test: register → verify gate → admin approve → match → chat → premium → block
```

## Day-to-day operations

- **Approving members**: open `kujilimasthu.com/admin`, log in, check each
  photo vs pose selfie (same face? correct pose? real single-person photo?),
  Approve or Reject with a reason.
- **Premium one-time ₹49 (men)**: member pays by UPI (QR / pay button in the
  Premium card, UPI ID `chinnuajesh@axl`), emails the payment screenshot to
  support@kujilimasthu.com, and taps *I have paid — request Premium* → check
  the ₹49 credit in your UPI app → Admin → Members → *Give premium*. It is
  one-time: never charge again, no auto-renewal. **Women need no action** —
  Premium FREE switches on automatically at verification approval. Once a
  gateway that supports dating is approved, wire checkout + webhook for
  automatic activation.
- **Safety**: Reports appear in Admin; use *Remove* for fake/abusive accounts.

## Known limitations / next steps

- Ephemeral disk + sleep on Render free (see above) — biggest one.
- No email sending yet: password reset codes are generated by admin in `/admin` (Password reset requests) and shared manually after verifying the member's registered email. Add an
  email provider + reset flow before scale.
- Chat is polling-based (5s), no push notifications, no voice verification yet.
- Photo screening is manual by design (no AI) — the admin queue is the gate.
- Legal pages are solid starter templates, not a lawyer's review; add the
  registered business name/address and named Grievance Officer once the
  business is registered.


Design: premium white-and-pink minimal theme (white base, soft pink tints, one rose accent), Hinge-like clean cards, standard Infinity Hearts logo and inline SVG line icons (no emoji nav/actions). Profile shows current plan (Free / Premium active / Premium FREE for women) with Upgrade to Premium opening the UPI ID + QR modal. Likes tab shows count + matches; free members see a blurred preview with View full details / See more profiles leading to the same upgrade modal, premium/women see full liked profiles with View profile and Share profile (public-safe text only). Landing includes clearly-labelled example profile cards with realistic hero-photo crops (illustrative only, not members).

Profile & account update (2026-12-23): Profile tab has Edit profile (name, age 18–99, city, bio, seeking, photo change still re-verifies) with the **email shown locked** (lock icon; server rejects any email-change attempt on `POST /api/profile`). Account security card at the bottom: Change password + Forgot/reset password help (request code → email support → admin 6-digit code → log out and enter code). **Hinge-style prompts** in registration (1) and Edit profile (up to 3): pick a question (“A perfect Sunday is...”, “I'm looking for...”, “Two truths and a lie...”, “My simple pleasure...”, “Together we could...”, etc.), tap an easy suggested answer or type your own; plus looking-for (serious/marriage/casual/friendship), interest chips (tap to choose + custom), and lifestyle (food, smoking, drinking, languages, education, work). Stored on the user (`prompts`, `lookingFor`, `lifestyle`), shown on deck cards, likes detail and own profile; old members without these fields load fine and see a “Complete your profile” prompt. **Delete account**: Profile danger zone → confirmation popup → `POST /api/account/delete-request` records a pending request (idempotent) and returns a ready `mailto:` draft to support@kujilimasthu.com (no email-sending infra); member sees pending state and can cancel. Admin `/admin` **Deletion requests** queue: Accept deletes the account + sessions + swipes/likes/matches/messages/blocks/reports/resets (backup files untouched), Decline keeps the account and notes the decline to the member. Service worker cache `kujilimasthu-v6`.

## 2026-12-23 major revision

- **Free members can chat with their matches** (read + send, server-enforced
  match-only). Free: view, pass, match chat. Premium one-time ₹49: like /
  super-like, see who liked you (full), unlimited swipes. Women Premium FREE.
  Copy updated on landing (hero, how-it-works, examples, Free vs Premium
  premium price cards, women, FAQ), in-app banners/gates/plan card, Terms
  and Refund pages. Account security shows **Reset password only** (no
  Change password UI).
- **Real stock photographs, not AI** (Pexels free license, downloaded and
  served locally — no hotlinking; example cards labelled Example profile):
  - `public/hero.jpg` — Indian couple laughing over coffee outdoors:
    https://images.pexels.com/photos/3794701/pexels-photo-3794701.jpeg
  - `public/photo-cafe.jpg` — Indian couple cozy conversation:
    https://images.pexels.com/photos/36683119/pexels-photo-36683119/free-photo-of-charming-couple-on-a-comfortable-date.jpeg
  - `public/photo-date.jpg` — couple at a cafe in Doiwala, India:
    https://images.pexels.com/photos/7495768/pexels-photo-7495768.jpeg
  (Old AI `hero.webp` removed; deploy must delete it in GitHub and add the
  three JPGs. Service worker cache `kujilimasthu-v8`.)
- Uniform white-pink design system: spacing scale, 24px card radius, 52px
  buttons/inputs, consistent logo size, section rhythm, premium Free vs
  Premium cards (crown, check/lock, Women ₹0 badge).
