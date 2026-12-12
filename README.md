# ORO Services

Public site for ORO Services, the parent of Emoro Building and Emporo Plumbing.

Home is the group overview. Each brand and each service has its own page. The enquiry form is at `/contact`. The privacy policy is at `/privacy`.

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Contact details on the site

Business phone numbers are not published.

| Team | Email |
| --- | --- |
| Emoro Building | info.emoro@orosvc.com |
| Emporo Plumbing | info.emporo@orosvc.com |
| ORO Services (parent / general) | info@orosvc.com |

The form sends an enquiry to the inbox that matches the brand. A photo is optional (JPEG, PNG, or WebP, up to 2 MB).

## Enquiry email (Gmail)

The form sends through Google Workspace SMTP (`smtp.gmail.com`) when both required variables are set on the Vercel project for Production and Preview. Do not commit them.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GMAIL_USER` | Yes | Workspace address that signs in, for example `pat.z@orosvc.com`. This is the From address. |
| `GMAIL_APP_PASSWORD` | Yes | App password for that account. Spaces are ignored. |
| `GOOGLE_GMAIL_REFRESH_TOKEN` | No | Offline token for the same mailbox, with `https://www.googleapis.com/auth/gmail.readonly`. After a native intro, the app looks up Gmail's message id and thread id with `rfc822msgid:` and stores those in Notion. The RFC Message-ID stays in the copy database. |
| `MAIL_FROM_NAME` | No | Display name. Defaults to `ORO Services`. |

The message is delivered to the brand inbox (`info.emoro@`, `info.emporo@`, or `info@`). Reply-To is the person who filled in the form. A photo up to 2 MB is attached when they add one.

Gmail only sends as `GMAIL_USER` (or an alias already set up on that account). The brand addresses stay the recipients.

If either required variable is missing, or Gmail rejects the message, the form does not crash. It shows a `mailto:` link to the matching inbox with the enquiry filled in. A photo cannot be attached to that link. The person is told to attach it in their email app.

Turn on 2-Step Verification for the sending account, then create an App Password. A Workspace admin may need to allow app passwords first. Redeploy after saving the variables.

The form also uses a hidden honeypot field and a simple per-instance limit of 5 submissions in 10 minutes.

## Address suggestions

The suburb field can suggest Australian addresses. It stays a normal text input unless this variable is set at build time. Do not commit the key.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | No | Browser key for Maps JavaScript API and Places API (New). |

The Maps script loads only after the person focuses the suburb field. A chosen place fills that same field with the formatted address. Results are limited to Australia and biased toward Melbourne and Victoria.

Use a browser key restricted to the HTTP referrers `https://www.orosvc.com/*` and `https://orosvc.com/*`, plus the Vercel preview host if previews should show suggestions. Restrict the key to Maps JavaScript API and Places API (New).

## Staff portal

The footer link Internal Login opens `/internal` on this site. After Google sign-in, Reports lists the job and safety forms. Stock dashboard is only a link to [tape.orosvc.com](https://tape.orosvc.com), which keeps its own sign-in.

`/internal` is not in the sitemap and is disallowed in `robots.txt`. The public pages and the enquiry form stay open without a session. There is still no middleware.

Sign-in is Google only. The allowlist is `INTERNAL_ALLOWED_EMAILS` (comma-separated). When that variable is blank, only `pat.z@orosvc.com` can sign in. Setting the variable replaces that default list, so `pat.z@orosvc.com` has to stay in the value or that account can no longer sign in. A rejected Google account is told it is not on the staff list. Failed attempts do not lock the account.

Drive filing uses an OAuth refresh token for `pat.z@orosvc.com` with the `drive.file` scope, so the app can only see files it creates. It creates `ORO Reports/<report type>/<year>/<date address>` and does not update or delete existing Drive files. The exact setup steps are in the pull request for this portal. `scripts/google-drive-consent.mjs` prints the one-time consent URL and the refresh token. Do not commit that token.

| Variable | Required | Purpose |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Yes | Web OAuth client. Staff sign-in asks only for `openid email`. |
| `GOOGLE_CLIENT_SECRET` | Yes | Matching client secret. |
| `INTERNAL_SESSION_SECRET` | Yes | At least 16 characters. Signs the staff session cookie. |
| `INTERNAL_ALLOWED_EMAILS` | No | Comma-separated staff emails. A blank value starts as `pat.z@orosvc.com`. Any other value replaces that list, so keep `pat.z@orosvc.com` in it. |
| `GOOGLE_DRIVE_REFRESH_TOKEN` | Yes, to file reports | Offline token with scope `https://www.googleapis.com/auth/drive.file`. |
| `DRIVE_FULL_CLIENT_ID` | Only for quote PDF replace | New Web OAuth client. Not the staff or jobs client. |
| `DRIVE_FULL_CLIENT_SECRET` | Only for quote PDF replace | Secret for that client. |
| `GOOGLE_DRIVE_FULL_REFRESH_TOKEN` | No | Optional env copy of the quote Drive refresh token. Otherwise the connect page stores it encrypted. |
| `REPORT_NOTIFY_EMAIL` | No | Office copy. Defaults to `pat.z@orosvc.com`. |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | No | Same mail path as the enquiry form. Reports still file when mail is unset. |
| `DATABASE_URL` | No | Postgres connection string for jobs. When it is unset, forms still file to Drive and the Jobs screen says the database is not connected. |

Quote PDF replacement uses a separate OAuth client. Do not add `https://www.googleapis.com/auth/drive` to the staff login client, the jobs client, or `GOOGLE_DRIVE_REFRESH_TOKEN`. In Google Cloud Console, create a new Web application client named ORO quote PDF. Authorised redirect URI: `https://www.orosvc.com/internal/platform/drive-connect/callback`. Leave the consent screen in Testing and add `pat.z@orosvc.com` as a test user. Do not create a service account key. Put the new client id in `DRIVE_FULL_CLIENT_ID` and the secret in `DRIVE_FULL_CLIENT_SECRET`. Sign in at `/internal/platform/drive-connect` as the owner. The refresh token is stored encrypted in `platform.drive_grant` on the platform test database, or set once as `GOOGLE_DRIVE_FULL_REFRESH_TOKEN`. It is never printed.

Redirect URI for staff sign-in: `https://www.orosvc.com/internal/auth/google/callback`. Local: `http://localhost:3000/internal/auth/google/callback`.

Do not commit the client secret, session secret, or refresh token.

## Field app

`/jobs` is a private phone app for depart, leave, and new work orders. It is not linked from the public site, not in the sitemap, and disallowed in `robots.txt`. Add it to the iPhone home screen from Safari. The installed name is ORO Jobs. The screens are in English. Job titles, addresses, summaries, and the SMS text itself still come from Make.

Sign-in is Google only (authorization code, with `state` and PKCE). The button opens `/jobs/auth/google`. Google returns to `/jobs/auth/google/callback`. The redirect URI is the request host plus that path, so the same deployment works on the apex, www, and a preview host.

Register these redirect URIs on the jobs OAuth client (`JOBS_GOOGLE_CLIENT_ID`), not the staff client:

| Host | Redirect URI |
| --- | --- |
| Production www | `https://www.orosvc.com/jobs/auth/google/callback` |
| Apex | `https://orosvc.com/jobs/auth/google/callback` |
| Local | `http://localhost:3000/jobs/auth/google/callback` |
| A Vercel preview | `https://<preview-host>/jobs/auth/google/callback` |

Only a verified Google email in `JOBS_ALLOWED_EMAILS` can sign in. Pat's address is `pat.z@orosvc.com`. Anyone else sees Not authorised. The session cookie is httpOnly, signed, and lasts about 180 days.

New work order has an optional voucher code. Codes look like `EMB-XXXXXX` or `EMP-XXXXXX`. The app sends it as the multipart field `voucher`.

From the iPhone home-screen icon, sign-in is a normal navigation to Google and back. iOS may open Google in Safari instead of the installed app. Safari and the home-screen app do not share cookies, so a sign-in that finishes in Safari does not unlock the icon. If Google shows `disallowed_useragent`, the home-screen webview was treated as an embedded browser. In that case, open `https://www.orosvc.com/jobs` in Safari and use it there. The callback stays under `/jobs`, which is the installed app's scope, so iOS can open the return URL in the icon when it stays in that window.

| Variable | Required | Purpose |
| --- | --- | --- |
| `JOBS_GOOGLE_CLIENT_ID` | Yes | Web OAuth client used only by `/jobs`. Do not reuse `GOOGLE_CLIENT_ID`. |
| `JOBS_GOOGLE_CLIENT_SECRET` | Yes | Matching client secret. Do not reuse `GOOGLE_CLIENT_SECRET`. |
| `JOBS_ALLOWED_EMAILS` | Yes | Comma-separated Google emails. Matching ignores case. Pat's address is `pat.z@orosvc.com`. A blank value lets nobody in. |
| `JOBS_SESSION_SECRET` | Yes | At least 16 characters. Signs the field session cookie. |
| `MAKE_JOBS_TODAY_URL` | Yes | Today's jobs webhook. |
| `MAKE_DEPART_URL` | Yes | Depart webhook. |
| `MAKE_LEAVE_URL` | Yes | Leave webhook. |
| `MAKE_NEWJOB_URL` | Yes | New work order webhook. |
| `MAKE_SHORTCUTS_SECRET` | Yes | Shared secret sent to those webhooks. Never put it in the browser. |

Do not commit the client secret, session secret, or webhook secret.

## HTTP and the canonical host

`https://www.orosvc.com` is the canonical host. Redirects from `http://` and from the apex domain are done by Vercel in front of this app. There is no `vercel.json` redirect and no middleware for them. See the pull request notes if `http://` is answered by Cloudflare instead of Vercel.
