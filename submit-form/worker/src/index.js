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
    "default-src 'none'; style-src 'unsafe-inline'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; form-action 'self'; base-uri 'none'",
};

function page(bodyHtml) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Submit a session for upload</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; margin: 0; padding: 24px 16px; line-height: 1.45; }
  main { max-width: 560px; margin: 0 auto; }
  h1 { font-size: 1.4rem; }
  label { display: block; font-weight: 600; margin: 18px 0 4px; }
  .hint { font-weight: 400; font-size: 0.9rem; opacity: 0.75; margin: 2px 0 6px; }
  input { width: 100%; box-sizing: border-box; padding: 10px; font-size: 1rem;
          border: 1px solid #8888; border-radius: 8px; background: transparent; color: inherit; }
  button { margin-top: 24px; width: 100%; padding: 12px; font-size: 1rem; font-weight: 600;
           border: 0; border-radius: 8px; background: #2563eb; color: #fff; cursor: pointer; }
  .error { border: 1px solid #dc2626; color: #dc2626; padding: 10px 12px; border-radius: 8px; }
  .ok { border: 1px solid #16a34a; color: #16a34a; padding: 10px 12px; border-radius: 8px; }
  .hp { position: absolute; left: -9999px; }
</style>
</head>
<body><main>${bodyHtml}</main></body>
</html>`;
}

export function renderForm(env, { error = "", values = {} } = {}) {
  if (env.SUBMISSIONS_PAUSED === "true") {
    return page(`<h1>Submissions are paused</h1>
      <p>Uploads are temporarily paused. Please try again later.</p>`);
  }
  const turnstile = env.TURNSTILE_SITE_KEY
    ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
       <div class="cf-turnstile" data-sitekey="${escapeHtml(env.TURNSTILE_SITE_KEY)}" style="margin-top:18px"></div>`
    : "";
  return page(`
    <h1>Submit a session for upload</h1>
    <p>No account or name needed. Paste the Google Drive link to the MP4, MP3, or M4A file;
       it will be uploaded to YouTube as <strong>unlisted</strong> and added to the playlist.</p>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <form method="post" action="/submit">
      <label for="drive_link">Google Drive link *</label>
      <p class="hint">Share link with viewer access, e.g. https://drive.google.com/file/d/.../view</p>
      <input id="drive_link" name="drive_link" type="url" required
             value="${escapeHtml(values.drive_link)}" placeholder="https://drive.google.com/file/d/.../view">

      <label for="session_number">Session number *</label>
      <input id="session_number" name="session_number" type="text" inputmode="numeric" required
             value="${escapeHtml(values.session_number)}" placeholder="264">

      <label for="ayat_discussed">Ayat discussed</label>
      <input id="ayat_discussed" name="ayat_discussed" type="text"
             value="${escapeHtml(values.ayat_discussed)}" placeholder="e.g. 5-12 or 15">

      <label for="surah_name">Surah name</label>
      <input id="surah_name" name="surah_name" type="text"
             value="${escapeHtml(values.surah_name)}" placeholder="Al-Baqarah">

      <label for="session_date">Date</label>
      <input id="session_date" name="session_date" type="date" value="${escapeHtml(values.session_date)}">

      <label for="password">Password *</label>
      <p class="hint">The shared submission password.</p>
      <input id="password" name="password" type="password" required autocomplete="off">

      <div class="hp" aria-hidden="true">
        <label>Website<input name="website" type="text" tabindex="-1" autocomplete="off"></label>
      </div>
      ${turnstile}
      <button type="submit">Submit for upload</button>
    </form>`);
}

function renderSuccess(title, ref) {
  return page(`
    <h1>Received, thank you</h1>
    <p class="ok">Your submission is being processed.</p>
    <p><strong>${escapeHtml(title)}</strong></p>
    <p>Downloading, converting, and uploading usually takes a while. The video will appear
       on YouTube as unlisted and be added to the playlist. No need to submit it again.</p>
    ${ref ? `<p class="hint">Reference: ${escapeHtml(ref)}</p>` : ""}`);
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

  if (await kv.get(`dup:${fileId}`)) {
    return { ok: false, status: 409, error: "This file was already submitted recently, so it is probably already uploading or uploaded. No need to send it again." };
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

async function recordSubmission(env, ip, value, ref) {
  const kv = env.SUBMISSIONS;
  if (!kv) return;
  const ipHash = (await sha256Hex(`${env.SUBMIT_PASSWORD}:${ip}`)).slice(0, 16);
  await Promise.all([
    kv.put(`dup:${value.fileId}`, ref, { expirationTtl: 7 * 24 * 3600 }),
    kv.put(
      `log:${ref}`,
      JSON.stringify({ at: new Date().toISOString(), title: value.title, fileId: value.fileId, ipHash }),
      { expirationTtl: 90 * 24 * 3600 },
    ),
  ]);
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
        authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/json",
        "user-agent": "upload-pipeline-submit-form",
      },
      body: JSON.stringify({
        ref: env.GITHUB_REF || "main",
        inputs: {
          drive_link: value.driveLink,
          title: value.title,
          playlist_id: env.DEFAULT_PLAYLIST_ID || "",
          keep_audio: false,
          keep_video: false,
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

  const ref = crypto.randomUUID().slice(0, 8);
  const res = await dispatchWorkflow(env, value).catch((err) => {
    console.error("GitHub dispatch request failed", err);
    return null;
  });
  if (!res || !res.ok) {
    console.error("GitHub dispatch failed", res ? res.status : "network error");
    return showError("We couldn't start the upload just now. Please wait a few minutes and try again; if it keeps failing, contact the owner.", 502);
  }

  await recordSubmission(env, ip, value, ref).catch((err) => console.error("KV log failed", err));
  return new Response(renderSuccess(value.title, env.SUBMISSIONS ? ref : ""), { headers: SECURITY_HEADERS });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/submit")) {
      return new Response(renderForm(env), { headers: SECURITY_HEADERS });
    }
    if (request.method === "POST" && url.pathname === "/submit") {
      return handleSubmit(request, env);
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  },
};
