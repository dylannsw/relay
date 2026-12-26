# Connecting your accounts

Relay talks to Gmail directly from your PC using **your own** OAuth app
registration. Nothing goes through a Relay server (there isn't one). You need to
create the registration once, then paste two values into
**Relay → Settings → Google → Sign-in setup**:

| Value | Where it comes from |
| --- | --- |
| Google OAuth client ID | Google Cloud Console |
| Google OAuth client secret | Google Cloud Console |

Expect about 10 minutes.

---

## Google (all Gmail / Google Workspace accounts)

1. Go to <https://console.cloud.google.com/> and sign in with any Google account
   (your personal one is fine). Create a new project named **Relay**.
2. **Enable the Gmail and Calendar APIs**: *APIs & Services → Library*, search "Gmail API",
   click **Enable**, then do the same for "Google Calendar API".
3. **Configure the consent screen**: *Google Auth Platform → Branding* (older UI:
   *OAuth consent screen*) → **Get started**.
   - App name: `Relay`, support email: your email.
   - Audience: **External**.
   - Contact email: your email → **Create**.
4. **Add the scopes**: *Data access → Add or remove scopes*, add these three
   → **Update → Save**:
   - `https://www.googleapis.com/auth/gmail.modify`
   - `https://www.googleapis.com/auth/calendar.events`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`
5. **Add yourself as a test user**: *Audience → Test users → Add users*, and add
   **every Gmail address** you want in Relay (personal and work).
6. **Create the client**: *Clients → Create client* → Application type **Desktop app**,
   name `Relay` → **Create**. Copy the **Client ID** and **Client secret** into Relay's Settings.

### Things to know

- **Weekly re-sign-in in "Testing" mode.** While the app's publishing status is
  *Testing*, Google expires refresh tokens after 7 days, so Relay will ask you to
  sign in again weekly. To stop that, go to *Audience* and click **Publish app**
  (status becomes *In production*). You don't need Google's verification for
  personal use. You'll just see a "Google hasn't verified this app" screen when
  signing in. Click **Advanced → Go to Relay**.
- **Work Gmail (Google Workspace).** Your company admin may block unverified
  third-party apps. If sign-in says the app is blocked, ask IT to allow it, or
  create the OAuth client inside the company's own Google Cloud org with
  Audience = **Internal**.
- Relay requests `gmail.modify`: read mail, change labels (read/star/archive),
  move to trash, and send. It cannot permanently delete mail.
- For Calendar, Relay requests `calendar.events` (see, create, change and RSVP to
  events on your calendars) and `calendar.calendarlist.readonly` (see which
  calendars you have, including subscribed ones like public holidays). Accounts
  added before Calendar existed need one more sign-in to allow it: *Settings →
  Calendar → Allow access*. On Google's consent screen, leave the Calendar boxes
  ticked.

---

## Adding accounts

1. Run Relay (`npm run app`), open **Settings → Google**, and paste the values under **Sign-in setup**. They save on their own.
2. On the same page, click **+** (Add account). Your browser opens. Pick the
   account, approve, and return to Relay. The first sync starts immediately.
3. Repeat for each account. Relay guesses a group (Personal, Work, or School) from the
   domain, and you can change it in Settings.

## Where Relay keeps data

| What | Where |
| --- | --- |
| Settings (client ID and secret) | `%APPDATA%\com.relay.mail\config.json` |
| Mail cache + accounts | `%APPDATA%\com.relay.mail\relay.db` (SQLite) |
| Refresh tokens | Inside `relay.db`, encrypted with Windows DPAPI (only your Windows user can decrypt them) |

Removing an account in Settings deletes its local cache and token. To fully
revoke access, also remove Relay at <https://myaccount.google.com/permissions>.

For development you can also set the `RELAY_GOOGLE_CLIENT_ID` and
`RELAY_GOOGLE_CLIENT_SECRET` environment variables instead of using the Settings screen.
