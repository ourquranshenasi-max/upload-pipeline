// Anonymous, password-protected submission form for the upload-pipeline repo.
//
// Flow: visitor fills the form -> this Worker checks the shared password,
// validates the Google Drive link and session details, applies soft rate
// limits (when a KV namespace is bound), then starts the existing GitHub
// Actions workflow via workflow_dispatch. The GitHub token and the password
// live only in Worker secrets; nothing sensitive reaches the browser.
// Uploads stay unlisted because the workflow/pipeline hardcodes that; the
// form deliberately offers no privacy, playlist, or keep-files choices.

const DRIVE_HOSTS = new Set(["drive.google.com", "docs.google.com"]);
const FILE_ID_RE = /^[A-Za-z0-9_-]{10,}$/;

export function extractDriveFileId(link) {
  const value = String(link ?? "").trim();
  if (!value) return null;
  // Bare file ID (the workflow accepts this too).
  if (/^[A-Za-z0-9_-]{25,}$/.test(value)) return value;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !DRIVE_HOSTS.has(url.hostname)) return null;
  const pathMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
  if (pathMatch && FILE_ID_RE.test(pathMatch[1])) return pathMatch[1];
  const idParam = url.searchParams.get("id");
  if (idParam && FILE_ID_RE.test(idParam)) return idParam;
  return null;
}

function clean(value, maxLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function buildTitle({ session, ayat, surah, date }) {
  let title = `Tafseer e Quran | Session ${session}`;
  if (ayat) title += ` | Ayat ${ayat}`;
  if (surah) title += ` | Surah ${surah}`;
  if (date) title += ` | ${date}`;
  return title;
}

// Returns { ok: true, value } or { ok: false, error } with a message that is
// safe to show the submitter.
export function validateSubmission(fields) {
  const driveLink = clean(fields.drive_link, 500);
  const session = clean(fields.session_number, 10);
  const ayat = clean(fields.ayat_discussed, 30);
  let surah = clean(fields.surah_name, 60);
  const date = clean(fields.session_date, 10);

  const fileId = extractDriveFileId(driveLink);
  if (!fileId) {
    return {
      ok: false,
      error:
        "That doesn't look like a Google Drive share link. Paste the full link, e.g. https://drive.google.com/file/d/.../view, and make sure sharing is set so anyone with the link can view it.",
    };
  }
  if (!/^\d{1,6}$/.test(session)) {
    return { ok: false, error: "Session number must be digits only, e.g. 264." };
  }
  if (ayat && !/^[0-9][0-9\s,\-–—]*$/.test(ayat)) {
    return { ok: false, error: "Ayat discussed should look like 5-12 or 15." };
  }
  surah = surah.replace(/^(surah|sura)\s+/i, "");
  if (surah && !/^[\p{L}][\p{L}\s'-]*$/u.test(surah)) {
    return { ok: false, error: "Surah name should contain letters only, e.g. Al-Baqarah." };
  }
  if (date) {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== date) {
      return { ok: false, error: "Date should be a real date in YYYY-MM-DD format." };
    }
  }

  const title = buildTitle({ session, ayat, surah, date });
  if (title.length > 100) {
    return {
      ok: false,
      error: "The generated video title is over YouTube's 100-character limit. Shorten the surah name or ayat range.",
    };
  }

  return {
    ok: true,
    value: {
      fileId,
      driveLink: `https://drive.google.com/file/d/${fileId}/view`,
      session,
      ayat,
      surah,
      date,
      title,
    },
  };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Hash both sides first so the comparison is constant-time and length-hiding.
export async function passwordMatches(given, expected) {
  if (!given || !expected) return false;
  const [a, b] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SECURITY_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; form-action 'self'; base-uri 'none'",
};

function page(bodyHtml, { refreshSeconds = 0 } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""}
<title>Tafseer Session Upload</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f1e7; --card: #fffdf7; --ink: #22332b; --muted: #6d7d73;
    --line: #e4dcc9; --teal: #0f766e; --teal-dark: #0b5a54; --gold: #b98f2e;
    --soft: #edf4ef; --error: #b3261e; --error-bg: #fdf0ef;
    --ok: #157347; --ok-bg: #ecf6ef; --shadow: 0 18px 45px rgba(59, 72, 52, .14);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #101713; --card: #18211c; --ink: #e9f0ea; --muted: #9db0a4;
      --line: #2b3a32; --teal: #14957f; --teal-dark: #0f766e; --gold: #d3ab55;
      --soft: #1d2b23; --error: #f2b8b5; --error-bg: #33201e;
      --ok: #8fd6ae; --ok-bg: #1c2f24; --shadow: 0 18px 45px rgba(0, 0, 0, .45);
    }
  }
  * { box-sizing: border-box; }
  body {
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    margin: 0; padding: 36px 16px 48px; line-height: 1.5; color: var(--ink);
    background:
      radial-gradient(560px 300px at 12% -60px, rgba(185, 143, 46, .16), transparent 65%),
      radial-gradient(640px 340px at 95% 0, rgba(15, 118, 110, .14), transparent 65%),
      var(--bg);
    min-height: 100vh;
  }
  main {
    max-width: 600px; margin: 0 auto; background: var(--card);
    border: 1px solid var(--line); border-radius: 24px;
    padding: 34px 30px 30px; box-shadow: var(--shadow);
  }
  @media (max-width: 540px) { main { padding: 26px 20px 24px; border-radius: 20px; } }
  .badge {
    width: 58px; height: 70px; margin: 0 auto 14px;
    border-radius: 29px 29px 14px 14px;
    background: linear-gradient(160deg, var(--teal), var(--teal-dark));
    display: flex; align-items: center; justify-content: center;
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .18), 0 8px 18px rgba(15, 118, 110, .28);
  }
  h1 {
    font-family: Georgia, "Times New Roman", serif; font-weight: 600;
    font-size: 1.75rem; text-align: center; margin: 0 0 6px; letter-spacing: .2px;
  }
  .subtitle { text-align: center; color: var(--muted); margin: 0 auto 16px; max-width: 44ch; }
  .rule { display: flex; align-items: center; gap: 12px; margin: 18px 6px 4px; color: var(--gold); }
  .rule::before, .rule::after { content: ""; flex: 1; border-top: 1px solid var(--line); }
  .rule span { font-size: .8rem; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin: 14px 0 6px; }
  .chip {
    font-size: .82rem; font-weight: 600; color: var(--teal-dark);
    background: var(--soft); border: 1px solid var(--line);
    padding: 4px 12px; border-radius: 999px;
  }
  @media (prefers-color-scheme: dark) { .chip { color: #7fd8c3; } }
  label { display: block; font-weight: 600; font-size: .95rem; margin: 18px 0 5px; }
  label .req { color: var(--gold); }
  .hint { font-weight: 400; font-size: .87rem; color: var(--muted); margin: 0 0 7px; }
  input {
    width: 100%; padding: 12px 14px; font-size: 1rem; color: inherit;
    border: 1.5px solid var(--line); border-radius: 12px; background: transparent;
    transition: border-color .15s ease, box-shadow .15s ease;
  }
  input::placeholder { color: var(--muted); opacity: .75; }
  input:focus {
    outline: none; border-color: var(--teal);
    box-shadow: 0 0 0 4px rgba(15, 118, 110, .16);
  }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  @media (max-width: 540px) { .row { grid-template-columns: 1fr; gap: 0; } }
  .preview {
    margin-top: 24px; background: var(--soft); border: 1px solid var(--line);
    border-radius: 14px; padding: 14px 16px 12px;
  }
  .preview-label {
    font-size: .72rem; font-weight: 700; letter-spacing: .14em;
    text-transform: uppercase; color: var(--gold); margin-bottom: 5px;
    display: flex; justify-content: space-between; align-items: baseline;
  }
  .preview-label .count { letter-spacing: 0; text-transform: none; color: var(--muted); font-weight: 600; }
  .preview-label .count.over { color: var(--error); }
  #title-preview {
    font-family: Georgia, "Times New Roman", serif; font-size: 1.06rem;
    line-height: 1.45; overflow-wrap: anywhere;
  }
  button {
    margin-top: 24px; width: 100%; padding: 14px; font-size: 1.02rem; font-weight: 700;
    border: 0; border-radius: 14px; cursor: pointer; color: #fff;
    background: linear-gradient(160deg, var(--teal), var(--teal-dark));
    box-shadow: 0 10px 22px rgba(15, 118, 110, .28);
    transition: transform .15s ease, box-shadow .15s ease;
  }
  button:hover { transform: translateY(-1px); box-shadow: 0 13px 26px rgba(15, 118, 110, .34); }
  button:active { transform: translateY(0); }
  button:disabled { opacity: .55; cursor: not-allowed; transform: none; box-shadow: none; }
  .error, .ok { padding: 12px 14px; border-radius: 12px; margin: 16px 0 4px; }
  .error { border: 1px solid var(--error); color: var(--error); background: var(--error-bg); }
  .ok { border: 1px solid var(--ok); color: var(--ok); background: var(--ok-bg); }
  .footer { text-align: center; color: var(--muted); font-size: .88rem; margin: 22px 0 0; }
  .center { text-align: center; }

  .btnlink {
    display: inline-block; margin-top: 18px; padding: 12px 22px; border-radius: 12px;
    font-weight: 700; text-decoration: none; color: #fff;
    background: linear-gradient(160deg, var(--teal), var(--teal-dark));
    box-shadow: 0 8px 18px rgba(15, 118, 110, .25);
  }
  .btnlink.secondary {
    background: transparent; color: var(--teal-dark);
    border: 1.5px solid var(--line); box-shadow: none; padding: 10px 18px;
  }
  @media (prefers-color-scheme: dark) { .btnlink.secondary { color: #7fd8c3; } }
  .steps { list-style: none; margin: 22px 4px 4px; padding: 0; }
  .steps li { padding: 7px 0; display: flex; gap: 12px; align-items: baseline; }
  .step-icon { width: 20px; text-align: center; flex: none; font-weight: 700; }
  .step-done { color: var(--muted); } .step-done .step-icon { color: var(--ok); }
  .step-active { font-weight: 700; } .step-active .step-icon { color: var(--gold); }
  .step-waiting { color: var(--muted); }
  .step-failed { color: var(--error); font-weight: 700; }
  .logs { margin-top: 20px; border: 1px solid var(--line); border-radius: 14px; padding: 12px 16px; background: var(--soft); }
  .logs summary { cursor: pointer; font-weight: 700; }
  .logs pre {
    margin: 12px 0 4px; max-height: 320px; overflow: auto; white-space: pre-wrap;
    overflow-wrap: anywhere; font-size: .8rem; line-height: 1.45;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .hp { position: absolute; left: -9999px; }
</style>
</head>
<body><main>${bodyHtml}</main></body>
</html>`;
}

const BADGE = `<div class="badge" aria-hidden="true">
  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 6c-1.6-1.5-3.8-2.2-6.5-2.2v13.2c2.7 0 4.9.7 6.5 2.2 1.6-1.5 3.8-2.2 6.5-2.2V3.8C15.8 3.8 13.6 4.5 12 6z"/>
    <path d="M12 6v13.2"/>
    <path d="M15.9 8.1a2.3 2.3 0 1 0 1.7 3.4 2.8 2.8 0 0 1-1.7-3.4z" fill="#e9c767" stroke="none"/>
  </svg>
</div>`;

const PLAYLIST_URL =
  "https://www.youtube.com/playlist?list=PLTq8rPuD_SWWN1lzlPtI-uxq_H8BnURrh";

function playlistLink(env, label = "View all sessions playlist") {
  const url = env.PLAYLIST_URL || PLAYLIST_URL;
  return `<p class="center"><a class="btnlink secondary" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a></p>`;
}

const TITLE_PREVIEW_SCRIPT = `<script>
(function () {
  var session = document.getElementById("session_number");
  var ayat = document.getElementById("ayat_discussed");
  var surah = document.getElementById("surah_name");
  var date = document.getElementById("session_date");
  var preview = document.getElementById("title-preview");
  var count = document.getElementById("title-count");
  if (!session || !preview) return;
  function clean(v) { return v.replace(/\\s+/g, " ").trim(); }
  function update() {
    var s = clean(session.value);
    var a = clean(ayat.value);
    var name = clean(surah.value).replace(/^(surah|sura)\\s+/i, "");
    var d = clean(date.value);
    var title = "Tafseer e Quran | Session " + (s || "\\u2026");
    if (a) title += " | Ayat " + a;
    if (name) title += " | Surah " + name;
    if (d) title += " | " + d;
    preview.textContent = title;
    if (s) {
      count.textContent = title.length + " / 100";
      count.classList.toggle("over", title.length > 100);
    } else {
      count.textContent = "";
      count.classList.remove("over");
    }
  }
  [session, ayat, surah, date].forEach(function (el) {
    el.addEventListener("input", update);
  });
  update();
})();
</script>`;


export function renderForm(env, { error = "", values = {}, health = null } = {}) {
  if (env.SUBMISSIONS_PAUSED === "true") {
    return page(`${BADGE}<h1>Submissions are paused</h1>
      <p class="subtitle">Uploads are temporarily paused. Please try again later.</p>`);
  }
  const turnstile = env.TURNSTILE_SITE_KEY
    ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
       <div class="cf-turnstile" data-sitekey="${escapeHtml(env.TURNSTILE_SITE_KEY)}" style="margin-top:18px"></div>`
    : "";
  return page(`
    ${BADGE}
    <h1>Tafseer Session Upload</h1>
    <p class="subtitle">Share a recording of a Quran tafseer session. Paste the Google Drive
       link and a few details, and it will be uploaded to YouTube as unlisted.</p>
    <div class="chips">
      <span class="chip">MP4 &middot; MP3 &middot; M4A</span>
    </div>
    ${playlistLink(env)}
    <div class="rule" aria-hidden="true"><span>&#10022;</span></div>
    ${health && !health.ok ? `<p class="error">Uploads are temporarily unavailable right now
      (the owner's access token needs attention, error ${escapeHtml(String(health.status || ""))}).
      Please contact the owner and try again later. Nothing you submit will be lost track of;
      it simply cannot start yet.</p>` : ""}
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <form method="post" action="/submit">
      <label for="drive_link">Google Drive link <span class="req">*</span></label>
      <p class="hint">Share link with viewer access, e.g. https://drive.google.com/file/d/.../view</p>
      <input id="drive_link" name="drive_link" type="url" required
             value="${escapeHtml(values.drive_link)}" placeholder="https://drive.google.com/file/d/.../view">

      <div class="row">
        <div>
          <label for="session_number">Session number <span class="req">*</span></label>
          <input id="session_number" name="session_number" type="text" inputmode="numeric" required
                 value="${escapeHtml(values.session_number)}" placeholder="264">
        </div>
        <div>
          <label for="session_date">Date</label>
          <input id="session_date" name="session_date" type="date" value="${escapeHtml(values.session_date)}">
        </div>
      </div>

      <div class="row">
        <div>
          <label for="ayat_discussed">Ayat discussed</label>
          <input id="ayat_discussed" name="ayat_discussed" type="text"
                 value="${escapeHtml(values.ayat_discussed)}" placeholder="e.g. 5-12 or 15">
        </div>
        <div>
          <label for="surah_name">Surah name</label>
          <input id="surah_name" name="surah_name" type="text"
                 value="${escapeHtml(values.surah_name)}" placeholder="Al-Baqarah">
        </div>
      </div>

      <div class="preview" aria-live="polite">
        <div class="preview-label"><span>Video title preview</span><span class="count" id="title-count"></span></div>
        <div id="title-preview">Tafseer e Quran | Session &hellip;</div>
      </div>

      <label for="password">Password <span class="req">*</span></label>
      <p class="hint">The shared submission password.</p>
      <input id="password" name="password" type="password" required autocomplete="off">

      <div class="hp" aria-hidden="true">
        <label>Website<input name="website" type="text" tabindex="-1" autocomplete="off"></label>
      </div>
      ${turnstile}
      <button type="submit" ${health && !health.ok ? "disabled" : ""}>Submit for upload</button>
    </form>
    ${TITLE_PREVIEW_SCRIPT}`);
}

function renderSuccess(title, ref, runUrl = "", env = {}) {
  return page(`
    ${BADGE}
    <h1>Received, thank you</h1>
    <p class="ok center">Your submission is being processed.</p>
    <div class="preview">
      <div class="preview-label"><span>Video title</span></div>
      <div id="title-preview">${escapeHtml(title)}</div>
    </div>
    <p class="subtitle" style="margin-top:18px">Downloading, converting, and uploading usually takes a few minutes.
       The video will appear on YouTube as unlisted and be added to the playlist.
       No need to submit it again.</p>
    ${ref ? `<p class="center"><a class="btnlink" href="/status/${escapeHtml(ref)}">View progress and logs</a></p>` : ""}
    ${runUrl ? `<p class="center"><a class="btnlink secondary" href="${escapeHtml(runUrl)}" target="_blank" rel="noopener">Full progress on GitHub</a></p>` : ""}
    ${playlistLink(env)}
    ${ref ? `<p class="hint center">Reference: ${escapeHtml(ref)}</p>` : ""}
    `);
}

async function verifyTurnstile(env, token, ip) {
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token ?? "", remoteip: ip }),
  });
  if (!res.ok) return false;
  const data = await res.json().catch(() => ({}));
  return data.success === true;
}

// Soft limits via KV. These are best-effort (KV is eventually consistent),
// which is fine for stopping casual spam and protecting the YouTube quota.
async function checkLimits(env, ip, fileId) {
  const kv = env.SUBMISSIONS;
  if (!kv) return { ok: true };
  const now = new Date();
  const day = now.toISOString().slice(0, 10).replace(/-/g, "");
  const hour = `${day}${String(now.getUTCHours()).padStart(2, "0")}`;
  const perIpLimit = Number(env.RATE_LIMIT_PER_IP_PER_HOUR || 5);
  const dailyLimit = Number(env.DAILY_LIMIT || 10);

  const dupRef = await kv.get(`dup:${fileId}`);
  if (dupRef) {
    // Allow resubmitting if the earlier attempt's workflow run failed
    // (e.g. YouTube daily upload limit), instead of blocking for 7 days.
    let previousFailed = false;
    try {
      const record = JSON.parse((await kv.get(`log:${dupRef}`)) || "null");
      if (record?.runId) {
        const { owner, repo } = repoParts(env);
        const runRes = await fetch(
          `https://api.github.com/repos/${owner}/${repo}/actions/runs/${record.runId}`,
          { headers: githubHeaders(env) },
        ).catch(() => null);
        if (runRes && runRes.ok) {
          const run = await runRes.json().catch(() => null);
          previousFailed = run?.status === "completed" && run?.conclusion !== "success";
        }
      }
    } catch { /* keep the duplicate block on any doubt */ }
    if (previousFailed) {
      await kv.delete(`dup:${fileId}`).catch(() => {});
    } else {
      return { ok: false, status: 409, error: "This file was already submitted recently, so it is probably already uploading or uploaded. No need to send it again." };
    }
  }
  const ipKey = `rl:ip:${ip}:${hour}`;
  const dayKey = `rl:global:${day}`;
  const [ipCount, dayCount] = await Promise.all([
    kv.get(ipKey).then((v) => Number(v || 0)),
    kv.get(dayKey).then((v) => Number(v || 0)),
  ]);
  if (ipCount >= perIpLimit) {
    return { ok: false, status: 429, error: "Too many submissions from this connection in the last hour. Please wait and try again." };
  }
  if (dayCount >= dailyLimit) {
    return { ok: false, status: 429, error: "Today's upload limit has been reached. Please try again tomorrow." };
  }
  await Promise.all([
    kv.put(ipKey, String(ipCount + 1), { expirationTtl: 3600 }),
    kv.put(dayKey, String(dayCount + 1), { expirationTtl: 90000 }),
  ]);
  return { ok: true };
}

async function recordSubmission(env, ip, value, ref, run = {}) {
  const kv = env.SUBMISSIONS;
  if (!kv) return false;
  const ipHash = (await sha256Hex(`${env.SUBMIT_PASSWORD}:${ip}`)).slice(0, 16);
  await Promise.all([
    kv.put(`dup:${value.fileId}`, ref, { expirationTtl: 7 * 24 * 3600 }),
    kv.put(
      `log:${ref}`,
      JSON.stringify({ at: new Date().toISOString(), title: value.title, fileId: value.fileId, ipHash, runId: run.runId || null, runUrl: run.runUrl || null }),
      { expirationTtl: 90 * 24 * 3600 },
    ),
  ]);
  return true;
}

async function dispatchWorkflow(env, value) {
  const owner = env.GITHUB_OWNER || "ourquranshenasi-max";
  const repo = env.GITHUB_REPO || "upload-pipeline";
  const workflow = env.WORKFLOW_FILE || "upload.yml";
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(env.GH_DISPATCH_TOKEN).trim()}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/json",
        "user-agent": "upload-pipeline-submit-form",
      },
      body: JSON.stringify({
        ref: env.GITHUB_REF || "main",
        return_run_details: true,
        // Only send inputs we set; omitted ones use the workflow defaults
        // (default playlist, keep_audio/keep_video false).
        inputs: {
          drive_link: value.driveLink,
          title: value.title,
          ...(env.DEFAULT_PLAYLIST_ID ? { playlist_id: env.DEFAULT_PLAYLIST_ID } : {}),
        },
      }),
    },
  );
  return res;
}

export async function handleSubmit(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  let form;
  try {
    form = await request.formData();
  } catch {
    return new Response(page(`<p class="error">Could not read that submission. Please go back and try again.</p>`),
      { status: 400, headers: SECURITY_HEADERS });
  }
  const fields = Object.fromEntries(
    ["drive_link", "session_number", "ayat_discussed", "surah_name", "session_date", "password", "website"]
      .map((name) => [name, String(form.get(name) ?? "")]),
  );
  const showError = (error, status = 400) =>
    new Response(renderForm(env, { error, values: fields }), { status, headers: SECURITY_HEADERS });

  if (env.SUBMISSIONS_PAUSED === "true") return showError("Submissions are paused right now.", 503);
  if (!env.SUBMIT_PASSWORD || !env.GH_DISPATCH_TOKEN) {
    console.error("Worker is missing SUBMIT_PASSWORD or GH_DISPATCH_TOKEN secret");
    return showError("The form is not fully set up yet. Please contact the owner.", 503);
  }
  // Honeypot: humans never see or fill this field.
  if (fields.website) return showError("Something went wrong. Please try again.", 400);

  if (!(await passwordMatches(fields.password, env.SUBMIT_PASSWORD))) {
    return showError("Incorrect password.", 401);
  }
  if (env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY) {
    const ok = await verifyTurnstile(env, form.get("cf-turnstile-response"), ip).catch(() => false);
    if (!ok) return showError("Captcha check failed. Please try again.", 400);
  }

  const validation = validateSubmission(fields);
  if (!validation.ok) return showError(validation.error, 400);
  const value = validation.value;

  const limits = await checkLimits(env, ip, value.fileId).catch((err) => {
    console.error("KV limit check failed", err);
    return { ok: true }; // KV trouble should not block a valid submission.
  });
  if (!limits.ok) return showError(limits.error, limits.status);

  const ref = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const res = await dispatchWorkflow(env, value).catch((err) => {
    console.error("GitHub dispatch request failed", err);
    return null;
  });
  if (!res || !res.ok) {
    const detail = res ? (await res.text().catch(() => "")).slice(0, 500) : "network error";
    console.error("GitHub dispatch failed", res ? res.status : "", detail);
    const code = res ? res.status : "network";
    const ownerHint = [401, 403, 404].includes(code)
      ? " This usually means the owner's access token has expired or lost permission, so please let the owner know."
      : " Please wait a few minutes and try again.";
    return showError(`We couldn't start the upload just now (error ${code}).${ownerHint}`, 502);
  }

  const runData = await res.json().catch(() => ({}));
  const run = {
    runId: runData.workflow_run_id || null,
    runUrl: runData.html_url || "",
  };
  const recorded = await recordSubmission(env, ip, value, ref, run)
    .catch((err) => { console.error("KV log failed", err); return false; });
  return new Response(renderSuccess(value.title, recorded ? ref : "", run.runUrl, env), { headers: SECURITY_HEADERS });
}


function githubHeaders(env) {
  return {
    authorization: `Bearer ${String(env.GH_DISPATCH_TOKEN || "").trim()}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "upload-pipeline-submit-form",
  };
}

function repoParts(env) {
  return {
    owner: env.GITHUB_OWNER || "ourquranshenasi-max",
    repo: env.GITHUB_REPO || "upload-pipeline",
    workflow: env.WORKFLOW_FILE || "upload.yml",
  };
}

const FRIENDLY_STEPS = [
  [/set up job/i, "Preparing"],
  [/checkout/i, "Preparing files"],
  [/set up python/i, "Preparing tools"],
  [/install/i, "Installing tools"],
  [/parse|prepare/i, "Reading submission details"],
  [/upload pipeline|run.*pipeline/i, "Downloading, converting and uploading"],
  [/summary|complete job|post /i, "Finishing up"],
];

function friendlyStep(name) {
  for (const [pattern, label] of FRIENDLY_STEPS) {
    if (pattern.test(name)) return label;
  }
  return name;
}

function cleanLogTail(text, maxLines = 50) {
  const lines = text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, ""))
    .filter((line) => line.trim() !== "");
  return lines.slice(-maxLines).join("\n");
}

function findYouTubeUrl(text) {
  const match = text.match(/https:\/\/(?:www\.)?youtube\.com\/watch\?v=[\w-]+|https:\/\/youtu\.be\/[\w-]+/);
  return match ? match[0] : "";
}


// Cached check that the GitHub token can still reach the workflow, so an
// expired or mis-permissioned token shows a clear banner on the form
// instead of failing only after someone fills it in.
let healthCache = { at: 0, result: null, fingerprint: "" };
function tokenFingerprint(token) {
  let hash = 0;
  for (const ch of String(token)) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
  return String(hash);
}
export async function checkDispatchHealth(env) {
  if (!env.GH_DISPATCH_TOKEN) return { ok: false, status: "missing" };
  const fingerprint = tokenFingerprint(env.GH_DISPATCH_TOKEN);
  const now = Date.now();
  if (healthCache.result && healthCache.fingerprint === fingerprint
      && now - healthCache.at < 15 * 60 * 1000) return healthCache.result;
  const kv = env.SUBMISSIONS;
  if (kv) {
    const cached = await kv.get("health:dispatch").catch(() => null);
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (parsed.fingerprint === fingerprint && now - parsed.at < 15 * 60 * 1000) {
          healthCache = { at: parsed.at, result: parsed.result, fingerprint };
          return parsed.result;
        }
      } catch { /* fall through to a fresh check */ }
    }
  }
  const { owner, repo, workflow } = repoParts(env);
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}`,
    { headers: githubHeaders(env) },
  ).catch(() => null);
  // Only auth/permission/not-found answers mean the token is the problem.
  // Network trouble or GitHub 5xx should not block submissions.
  const result = !res || res.ok || ![401, 403, 404].includes(res.status)
    ? { ok: true, status: res ? res.status : "network" }
    : { ok: false, status: res.status };
  if (!result.ok) console.error("Dispatch health check failed", result.status);
  healthCache = { at: now, result, fingerprint };
  if (kv) {
    await kv.put("health:dispatch", JSON.stringify({ at: now, result, fingerprint }),
      { expirationTtl: 3600 }).catch(() => {});
  }
  return result;
}

export function diagnoseFailure(logText) {
  const text = (logText || "").toLowerCase();
  if (/invalid_grant|token.*(expired|revoked)|refresh token/.test(text)) {
    return "The YouTube authorization has expired. The owner needs to refresh the YouTube token in the repo secrets, then this session can be submitted again.";
  }
  if (/quota|quotaexceeded|daily limit|uploadlimitexceeded|exceeded.*upload.*limit/.test(text)) {
    return "YouTube's daily upload quota is used up. Please try again tomorrow.";
  }
  if (/permission|not shared|anyone with the link|403|404|not found|unable to download|download.*fail/.test(text)) {
    return "The file could not be downloaded from Google Drive. Please check the link is shared with viewer access (anyone with the link) and points to an MP4, MP3, or M4A file, then submit again.";
  }
  if (/no space|disk|too large|file size/.test(text)) {
    return "The file may be too large for the upload runner. Please contact the owner.";
  }
  if (/playlist/.test(text)) {
    return "The video may have uploaded, but adding it to the playlist failed. Please contact the owner before resubmitting, to avoid a duplicate.";
  }
  return "";
}

export async function handleStatus(env, ref) {
  const kv = env.SUBMISSIONS;
  const recordRaw = kv ? await kv.get(`log:${ref}`).catch(() => null) : null;
  if (!recordRaw) {
    return new Response(page(`${BADGE}<h1>Status not found</h1>
      <p class="subtitle">This progress link is unknown or has expired.
      If you just submitted, please use the link from the confirmation page.</p>
      <p class="center"><a class="btnlink" href="/">Back to the upload form</a></p>`),
      { status: 404, headers: SECURITY_HEADERS });
  }
  const record = JSON.parse(recordRaw);
  const { owner, repo, workflow } = repoParts(env);
  const actionsUrl = `https://github.com/${owner}/${repo}/actions/workflows/${workflow}`;

  if (!record.runId) {
    return new Response(page(`${BADGE}<h1>Upload progress</h1>
      <div class="preview"><div class="preview-label"><span>Video title</span></div>
      <div id="title-preview">${escapeHtml(record.title || "")}</div></div>
      <p class="subtitle" style="margin-top:18px">This submission was received before live tracking
      was added, so detailed progress is not available here.</p>
      <p class="center"><a class="btnlink" href="${actionsUrl}" target="_blank" rel="noopener">View uploads on GitHub</a></p>`),
      { headers: SECURITY_HEADERS });
  }

  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const [runRes, jobsRes] = await Promise.all([
    fetch(`${api}/actions/runs/${record.runId}`, { headers: githubHeaders(env) }).catch(() => null),
    fetch(`${api}/actions/runs/${record.runId}/jobs`, { headers: githubHeaders(env) }).catch(() => null),
  ]);
  const run = runRes && runRes.ok ? await runRes.json().catch(() => null) : null;
  const jobsData = jobsRes && jobsRes.ok ? await jobsRes.json().catch(() => null) : null;
  const job = jobsData?.jobs?.[0] || null;

  const status = run?.status || "unknown";
  const conclusion = run?.conclusion || "";
  const done = status === "completed";
  const succeeded = done && conclusion === "success";
  const failed = done && !succeeded;

  let headline = "Processing your upload";
  let note = "This page refreshes automatically every 15 seconds. You can also bookmark it and come back later.";
  if (["queued", "waiting", "pending", "requested"].includes(status)) {
    headline = "In the queue";
    note = "Your upload is waiting its turn. This page refreshes automatically every 15 seconds.";
  } else if (succeeded) {
    headline = "Uploaded";
    note = "Your video is on YouTube as unlisted and added to the playlist.";
  } else if (failed) {
    headline = "Something went wrong";
    note = "The upload did not finish. Please contact the owner and mention the reference below.";
  }
  else if (status === "unknown") {
    headline = "Checking progress";
    note = "We could not reach GitHub just now. This page will try again shortly.";
  }

  let logTail = "";
  let fullLog = "";
  let youtubeUrl = "";
  if (job?.id) {
    const logRes = await fetch(`${api}/actions/jobs/${job.id}/logs`, {
      headers: githubHeaders(env),
    }).catch(() => null);
    if (logRes && logRes.ok) {
      const text = await logRes.text().catch(() => "");
      fullLog = text;
      logTail = cleanLogTail(text);
      youtubeUrl = findYouTubeUrl(text);
    }
  }

  const diagnosis = failed ? diagnoseFailure(fullLog || logTail) : "";
  if (diagnosis) note = diagnosis;

  const steps = (job?.steps || [])
    .filter((step) => !/^post /i.test(step.name))
    .map((step) => {
      let icon = "○";
      let cls = "step-waiting";
      if (step.status === "completed" && step.conclusion === "success") { icon = "✓"; cls = "step-done"; }
      else if (step.status === "completed" && step.conclusion === "failure") { icon = "✗"; cls = "step-failed"; }
      else if (step.status === "in_progress") { icon = "●"; cls = "step-active"; }
      return `<li class="${cls}"><span class="step-icon">${icon}</span>${escapeHtml(friendlyStep(step.name))}</li>`;
    })
    .join("");

  const runUrl = record.runUrl || `https://github.com/${owner}/${repo}/actions/runs/${record.runId}`;
  return new Response(page(`
    ${BADGE}
    <h1>${escapeHtml(headline)}</h1>
    <p class="${succeeded ? "ok" : failed ? "error" : "subtitle"} center">${escapeHtml(note)}</p>
    <div class="preview"><div class="preview-label"><span>Video title</span></div>
    <div id="title-preview">${escapeHtml(record.title || "")}</div></div>
    ${steps ? `<ul class="steps">${steps}</ul>` : ""}
    ${succeeded && youtubeUrl ? `<p class="center"><a class="btnlink" href="${escapeHtml(youtubeUrl)}" target="_blank" rel="noopener">Watch on YouTube</a></p>` : ""}
    ${succeeded ? playlistLink(env) : ""}
    ${logTail ? `<details class="logs" ${failed ? "open" : ""}><summary>View logs</summary><pre>${escapeHtml(logTail)}</pre></details>`
      : `<p class="hint center" style="margin-top:18px">Detailed logs appear here as the upload progresses.</p>`}
    <p class="center"><a class="btnlink secondary" href="${escapeHtml(runUrl)}" target="_blank" rel="noopener">Full progress on GitHub</a></p>
    <p class="hint center">Reference: ${escapeHtml(ref)}</p>`,
    { refreshSeconds: done ? 0 : 15 }),
    { headers: SECURITY_HEADERS });
}


export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/submit")) {
      const health = await checkDispatchHealth(env).catch(() => null);
      return new Response(renderForm(env, { health }), { headers: SECURITY_HEADERS });
    }
    if (request.method === "POST" && url.pathname === "/submit") {
      return handleSubmit(request, env);
    }
    const statusMatch = url.pathname.match(/^\/status\/([a-f0-9]{8,32})$/);
    if (request.method === "GET" && statusMatch) {
      return handleStatus(env, statusMatch[1]);
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  },
};
