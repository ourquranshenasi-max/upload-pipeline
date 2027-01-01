# GitHub Actions Setup Guide

## 1. Create GitHub Repository

```bash
cd d:/personal_projects/tafseer/github_repo
git init
git add .
git commit -m "Initial commit: Tafseer pipeline + GitHub Actions"
```

Create repo on GitHub (private recommended), then:
```bash
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git push -u origin main
```

---

## 2. Add Required Secrets

Go to: **Repository → Settings → Secrets and variables → Actions → New repository secret**

| Secret Name | Value | How to Get |
|-------------|-------|------------|
| `CLIENT_SECRET_JSON` | Full contents of `client_secret_*.json` | Copy from your local file |
| `TOKEN_DRIVE_JSON` | Full contents of `token_drive.json` | Copy from your local file |
| `TOKEN_YOUTUBE_JSON` | Full contents of `token.json` | Copy from your local file |
| `PIPELINE_PASSWORD` | Your web UI password (e.g., `tafseer2024`) | Set any secure password |

> ⚠️ **Important:** Paste the **entire JSON content** including braces `{}`. Use a text editor to copy, not terminal output which may truncate.

---

## 3. Test the Workflow

1. Go to **Actions** tab in your GitHub repo
2. Click **"Tafseer Upload Pipeline"** on left sidebar
3. Click **"Run workflow"** (top right)
4. Fill in:
   - **Drive link**: Your Google Drive share link
   - **Title** (optional): Custom video title
   - **Playlist ID** (optional): Different playlist
   - **Keep audio/video**: Check if you want to retain files
5. Click **"Run workflow"**

---

## 4. Monitor Progress

- Click the running workflow to see live logs
- Wait for completion (green checkmark = success)
- Check **Artifacts** at bottom of run page for `pipeline.log`

---

## 5. Token Refresh (Important!)

**YouTube/Drive tokens expire (~7 days).** When uploads fail with "invalid_grant":

1. Re-authenticate locally:
   ```bash
   cd d:/personal_projects/tafseer/code_upload
   python tafseer_pipeline.py --reauth  # or delete tokens and re-run
   ```

2. Copy new `token.json` and `token_drive.json` contents

3. Update GitHub secrets (same names)

4. Re-run workflow

---

## 6. Optional: Auto-run on Schedule

Edit `.github/workflows/upload.yml` and add:

```yaml
on:
  workflow_dispatch:
    # ... existing inputs ...
  schedule:
    - cron: '0 2 * * *'  # Daily at 2 AM UTC (adjust as needed)
```

Then you'd need a way to feed Drive links automatically (e.g., from a Google Sheet via API).

---

## 7. From Your Phone

- **GitHub Mobile App** → Your Repo → Actions → Run workflow
- Or: `gh workflow run upload.yml -f drive_link="..."` via Termux/SSH

---

## Troubleshooting

| Error | Fix |
|-------|-----|
| `invalid_grant` | Refresh tokens (step 5) |
| `ffmpeg not found` | Workflow installs it automatically |
| `quota exceeded` | YouTube API daily limit — wait 24h |
| `file too large` | GitHub Actions: 2hr timeout, 14GB RAM |
| `permission denied` | Check token has `youtube.upload` + `youtube.force-ssl` scopes |

---

## Local vs GitHub Actions

| Use Case | Best Option |
|----------|-------------|
| Daily use, large videos | Local PC + Cloudflare Tunnel |
| PC off, occasional uploads | GitHub Actions |
| Automated scheduled uploads | GitHub Actions + cron |
| Team access | GitHub Actions (shared repo) |

---

## Security Notes

- ✅ Repo is **private** — only you (and collaborators) see secrets
- ✅ Tokens only live in GitHub Secrets (encrypted)
- ✅ Artifacts (logs) auto-expire in 7 days
- ⚠️ Rotate tokens if repo access changes
- ⚠️ Don't fork public repos with secrets