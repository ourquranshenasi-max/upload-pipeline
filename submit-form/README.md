# Anonymous submission form

A simple web form so anyone with the link and the shared password can submit
a session for upload — no GitHub account, no name, no issue. The form checks
the password, validates the Google Drive link (MP4/MP3/M4A) and session
details, then starts the existing **Upload to YouTube** GitHub Actions
workflow. Uploads land on YouTube as **unlisted** and are added to the
default playlist, exactly as before.

```
visitor -> form (Cloudflare Worker) -> workflow_dispatch -> GitHub Actions -> YouTube (unlisted)
```

The password and GitHub token exist only as Worker secrets. Nothing
sensitive is sent to the browser.

## What submitters see

Fields mirror the old issue form: Drive link and session number (required),
ayat discussed, surah name, date (optional), plus the shared password.
Playlist choice and keep-files options are intentionally not exposed to
anonymous submitters; the default playlist is used and no artifacts are kept.
The page shows a live preview of the video title as the form is filled in.
After submitting, the confirmation page links to a progress page
(`/status/<reference>`) that auto-refreshes with progress steps and the
latest workflow log lines, and shows the YouTube link when the upload
finishes.

## One-time setup

### 0. Apply the hardened workflow (required before deploying the form)

The file `submit-form/github/upload.yml` in this repo is a hardened
replacement for `.github/workflows/upload.yml`. It must be applied by the
repo owner, because GitHub does not let apps modify workflow files without
a special permission. The old workflow interpolates submitter input into
shell commands and `eval`s them, which is unsafe once anonymous submitters
can trigger it.

To apply it: open `submit-form/github/upload.yml` on GitHub, copy its full
contents, then open `.github/workflows/upload.yml`, click the pencil
(edit) icon, select all, paste, and commit. Behavior is otherwise the
same: issue submissions with the `upload-request` label still work, and
uploads are still unlisted.

### 1. Create a fine-grained GitHub token for the form

GitHub → Settings → Developer settings → Fine-grained tokens → Generate:

- Repository access: **only** `upload-pipeline`
- Permissions: **Actions: Read and write** (nothing else)
- Expiration: pick a date you will remember to rotate (e.g. 1 year)

Copy the token; you will paste it into Cloudflare in step 3. Never commit it
or send it in chat.

### 2. Create a free Cloudflare account

Sign up at cloudflare.com (free plan is enough). You will deploy the Worker
in `worker/` with Wrangler, Cloudflare's CLI:

```bash
cd submit-form/worker
npm install
npx wrangler login
```

### 3. KV namespace (rate limits, duplicates, log)

Nothing to do: `wrangler.toml` declares the `SUBMISSIONS` KV binding
without an id, so Wrangler automatically creates the namespace on first
deploy and writes the id back into your local `wrangler.toml`. Commit that
updated file afterwards so future deploys reuse the same namespace.

### 4. Deploy

```bash
npx wrangler deploy
```

Wrangler prints your form URL, like
`https://upload-pipeline-submit.<your-subdomain>.workers.dev`.
Until the secrets in step 5 are set, the form safely refuses submissions.

### 5. Set the secrets

```bash
npx wrangler secret put SUBMIT_PASSWORD     # the shared password you give submitters
npx wrangler secret put GH_DISPATCH_TOKEN   # the fine-grained token from step 1
```

Each command prompts you to paste the value (it is not echoed). Use a
**new** password for this form, not one that has appeared anywhere in
this public repo (see "Security cleanup" below). Once both are set, share
the form link plus the password with submitters.

### 6. Test

Submit a real (or throwaway) Drive link through the form and watch the run
under the repo's **Actions** tab. Confirm the video arrives unlisted in the
playlist. Also test a wrong password (should be rejected) and submitting
the same file twice (second attempt should say it was already submitted).

## Optional: captcha

To add Cloudflare Turnstile: create a Turnstile widget in the Cloudflare
dashboard, put its site key in `TURNSTILE_SITE_KEY` in `wrangler.toml`, run
`npx wrangler secret put TURNSTILE_SECRET`, and redeploy.

## Working on this in future

You do not need a computer running for the form to work. It lives on
Cloudflare, uploads run on GitHub Actions, and both are free at this scale.
You only need your computer (with Node.js installed) when you want to
change something.

Where things live:

| Piece | Location |
| --- | --- |
| Form code | `submit-form/worker/src/index.js` in this repo |
| Form settings | `submit-form/worker/wrangler.toml` |
| Live form | Cloudflare dashboard -> Workers & Pages -> `upload-pipeline-submit` |
| Password + GitHub token | Cloudflare Worker secrets (never in the repo) |
| Upload workflow | `.github/workflows/upload.yml` |
| Submission log / rate limits | Cloudflare KV namespace bound as `SUBMISSIONS` |

### Updating the form after a code change

```bash
cd upload-pipeline/submit-form/worker
git pull
npm install          # only needed the first time, or after dependency changes
npx wrangler login   # only if you logged out since last time
npx wrangler deploy
```

Secrets survive deploys; you do not re-enter the password or token.
After deploying, hard-refresh the form page (Ctrl+F5) if it looks unchanged.
When you are done, `npx wrangler logout` removes the Cloudflare login from
your computer. The form keeps running without it.

### Running the tests

```bash
cd submit-form/worker
npm test
```

### Watching live logs

```bash
cd submit-form/worker
npx wrangler tail
```

Leave it running, submit the form, and watch for errors. Ctrl+C stops it.
The same logs are in the Cloudflare dashboard under the Worker's Logs tab.

### Day-to-day controls

- **Pause submissions:** set `SUBMISSIONS_PAUSED = "true"` in
  `wrangler.toml` and redeploy. Set it back to `"false"` and redeploy to
  resume.
- **Change the shared password:**
  `npx wrangler secret put SUBMIT_PASSWORD` and type the new one. Takes
  effect immediately, no redeploy needed. Tell submitters the new password.
- **Rotate the GitHub token** (before it expires, or if it leaks): create a
  new fine-grained token exactly as in setup step 1 (only this repo,
  Actions: Read and write), then
  `npx wrangler secret put GH_DISPATCH_TOKEN` and paste it. Delete the old
  token in GitHub afterwards. If the token expires, submissions fail with
  the "couldn't start the upload" message until you do this, so set a
  calendar reminder a week before its expiry date.
- **Limits:** `RATE_LIMIT_PER_IP_PER_HOUR` (default 5) and `DAILY_LIMIT`
  (default 10) in `wrangler.toml`, then redeploy. Note the YouTube API
  quota allows roughly 6 uploads/day on the default quota, so a daily
  limit near that protects the quota from being burned by spam.
- **Submission log:** stored privately in KV as `log:<reference>` entries
  (title, Drive file ID, timestamp, hashed IP, workflow run link; kept
  90 days). Duplicate Drive files are blocked for 7 days. You can browse
  KV in the Cloudflare dashboard under Storage & Databases -> KV.

### Troubleshooting

The form checks every 15 minutes that its GitHub token can still reach the
workflow. If the token has expired or lost permission, the form itself
shows an "Uploads are temporarily unavailable" banner with the error code
and disables the submit button, so submitters find out before filling
anything in. If a submission does fail to start, the error message shows
the code (401/403/404 usually means the token needs attention). Once a
run has started, its progress page shows the steps and log tail, and
translates common failures (expired YouTube authorization, daily quota,
unshared Drive file) into plain words.

For anything else, run `npx wrangler tail`, submit the form, and read the
error line:

- `GitHub dispatch failed 401` - the token value in the
  `GH_DISPATCH_TOKEN` secret is wrong or expired. Regenerate the token and
  set the secret again.
- `GitHub dispatch failed 403` - the token exists but is not allowed to
  start workflows. On the token's GitHub settings page check: repository
  access is only `upload-pipeline`, and Actions permission is
  **Read and write** (not Read-only). Fix, regenerate, set the secret again.
- `GitHub dispatch failed 404` - the token cannot see the repo or workflow,
  usually because the repository was not selected on the token.
- "Incorrect password" for everyone - the `SUBMIT_PASSWORD` secret is not
  what you think it is. Set it again with `npx wrangler secret put
  SUBMIT_PASSWORD`.
- Form loads but submissions say the form is not fully set up - one of the
  two secrets is missing. Set both as in setup step 5.
- Upload starts but fails in Actions - open the run in the repo's Actions
  tab (the progress page links to it). Common causes: the Drive file is
  not shared with viewer access, the file is too large, or the YouTube
  daily quota is used up.

## Security cleanup (do this before sharing the form link)

This repo is public, and older files contain password material: an example
password in `SETUP_GITHUB.md` and a hardcoded fallback password in
`code_upload/server.py`. Treat any password that ever appeared in the repo
as compromised:

1. Rotate `PIPELINE_PASSWORD` in the repo's Actions secrets, and use a
   different new password for the form (`SUBMIT_PASSWORD`).
2. Remove the example password from `SETUP_GITHUB.md` and the hardcoded
   fallback from `code_upload/server.py` (fail closed if the env var is
   unset).
3. Consider making the repo private, as `SETUP_GITHUB.md` itself recommends.
   Note the form backend does not care either way; the token is scoped to
   this repo only.

The workflow in `.github/workflows/upload.yml` passes all submitter input
through environment variables and argument arrays (no `eval`, no shell
interpolation), so a crafted title or link cannot run commands in Actions
or reach the YouTube secrets. Keep it that way when editing.
