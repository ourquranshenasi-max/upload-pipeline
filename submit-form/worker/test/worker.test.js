import assert from "node:assert/strict";
import test from "node:test";
import worker, {
  buildTitle,
  diagnoseFailure,
  extractDriveFileId,
  passwordMatches,
  validateSubmission,
} from "../src/index.js";

const DRIVE_ID = "1abcDEF1234567890xyzABC456789";
const DRIVE_LINK = `https://drive.google.com/file/d/${DRIVE_ID}/view?usp=sharing`;

test("extractDriveFileId accepts Drive share links and bare IDs", () => {
  assert.equal(extractDriveFileId(DRIVE_LINK), DRIVE_ID);
  assert.equal(extractDriveFileId(`https://drive.google.com/open?id=${DRIVE_ID}`), DRIVE_ID);
  assert.equal(extractDriveFileId(DRIVE_ID), DRIVE_ID);
});

test("extractDriveFileId rejects other hosts and junk", () => {
  assert.equal(extractDriveFileId("https://example.com/file/d/1abcDEF1234567890xyzABC456789/view"), null);
  assert.equal(extractDriveFileId("https://drive.google.com.evil.com/file/d/1abcDEF1234567890xyzABC456789/view"), null);
  assert.equal(extractDriveFileId("not a link"), null);
  assert.equal(extractDriveFileId(""), null);
});

test("buildTitle matches the issue-form title format", () => {
  assert.equal(
    buildTitle({ session: "264", ayat: "5-12", surah: "Al-Baqarah", date: "2027-01-01" }),
    "Tafseer e Quran | Session 264 | Ayat 5-12 | Surah Al-Baqarah | 2027-01-01",
  );
  assert.equal(buildTitle({ session: "264", ayat: "", surah: "", date: "" }),
    "Tafseer e Quran | Session 264");
});

test("validateSubmission normalizes a good submission", () => {
  const result = validateSubmission({
    drive_link: DRIVE_LINK,
    session_number: "264",
    ayat_discussed: "5-12",
    surah_name: "Surah Al-Baqarah",
    session_date: "2027-01-01",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.driveLink, `https://drive.google.com/file/d/${DRIVE_ID}/view`);
  assert.equal(result.value.title,
    "Tafseer e Quran | Session 264 | Ayat 5-12 | Surah Al-Baqarah | 2027-01-01");
});

test("validateSubmission rejects shell metacharacters and bad fields", () => {
  const base = { drive_link: DRIVE_LINK, session_number: "264" };
  assert.equal(validateSubmission({ ...base, session_number: "264; rm -rf" }).ok, false);
  assert.equal(validateSubmission({ ...base, surah_name: 'x"; curl evil #' }).ok, false);
  assert.equal(validateSubmission({ ...base, ayat_discussed: "$(reboot)" }).ok, false);
  assert.equal(validateSubmission({ ...base, session_date: "2027-02-30" }).ok, false);
  assert.equal(validateSubmission({ ...base, drive_link: "https://example.com/a.mp3" }).ok, false);
});

test("passwordMatches is exact", async () => {
  assert.equal(await passwordMatches("correct horse", "correct horse"), true);
  assert.equal(await passwordMatches("correct hors", "correct horse"), false);
  assert.equal(await passwordMatches("", "correct horse"), false);
});

function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.get(key) ?? null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
  };
}

function submitRequest(fields) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  return new Request("https://form.example/submit", { method: "POST", body });
}

const goodFields = {
  drive_link: DRIVE_LINK,
  session_number: "264",
  ayat_discussed: "5-12",
  surah_name: "Al-Baqarah",
  session_date: "2027-01-01",
  password: "test-password",
};

test("submit dispatches the workflow with structured inputs", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return Response.json({
      workflow_run_id: 12345,
      html_url: "https://github.com/ourquranshenasi-max/upload-pipeline/actions/runs/12345",
    });
  });
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token", SUBMISSIONS: fakeKv() };
  const res = await worker.fetch(submitRequest(goodFields), env);
  assert.equal(res.status, 200);
  const successHtml = await res.text();
  assert.match(successHtml, /Received, thank you/);
  assert.match(successHtml, /View progress and logs/);
  assert.match(successHtml, /\/status\/[a-f0-9]{16}/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url,
    /api\.github\.com\/repos\/ourquranshenasi-max\/upload-pipeline\/actions\/workflows\/upload\.yml\/dispatches/);
  const payload = JSON.parse(calls[0].init.body);
  assert.equal(payload.ref, "main");
  assert.equal(payload.return_run_details, true);
  assert.equal(payload.inputs.drive_link, `https://drive.google.com/file/d/${DRIVE_ID}/view`);
  assert.equal(payload.inputs.title,
    "Tafseer e Quran | Session 264 | Ayat 5-12 | Surah Al-Baqarah | 2027-01-01");
  assert.equal("keep_audio" in payload.inputs, false);
  assert.equal("keep_video" in payload.inputs, false);
  assert.equal("playlist_id" in payload.inputs, false);
  assert.equal(calls[0].init.headers.authorization, "Bearer token");
});

test("wrong password never reaches GitHub", async (t) => {
  let called = false;
  t.mock.method(globalThis, "fetch", async () => { called = true; return new Response(null, { status: 204 }); });
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token" };
  const res = await worker.fetch(submitRequest({ ...goodFields, password: "nope" }), env);
  assert.equal(res.status, 401);
  assert.equal(called, false);
});

test("duplicate file is rejected when KV is bound", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
  const kv = fakeKv();
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token", SUBMISSIONS: kv };
  const first = await worker.fetch(submitRequest(goodFields), env);
  assert.equal(first.status, 200);
  const second = await worker.fetch(submitRequest(goodFields), env);
  assert.equal(second.status, 409);
});

test("missing secrets fail closed", async () => {
  const res = await worker.fetch(submitRequest(goodFields), {});
  assert.equal(res.status, 503);
});

test("GET / serves the form without leaking secrets", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: 1 }));
  const res = await worker.fetch(new Request("https://form.example/"),
    { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token" });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Google Drive link/);
  assert.match(html, /Tafseer Session Upload/);
  assert.match(html, /id="title-preview"/);
  assert.match(html, /Video title preview/);
  assert.match(html, /View all sessions playlist/);
  assert.match(html, /youtube\.com\/playlist\?list=PLTq8rPuD_SWWN1lzlPtI-uxq_H8BnURrh/);
  assert.doesNotMatch(html, /test-password/);
});

test("status page shows steps, logs, and YouTube link", async (t) => {
  const kv = fakeKv();
  kv.store.set("log:abcdef0123456789", JSON.stringify({
    title: "Tafseer e Quran | Session 264",
    runId: 12345,
    runUrl: "https://github.com/ourquranshenasi-max/upload-pipeline/actions/runs/12345",
  }));
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/actions/runs/12345")) {
      return Response.json({ status: "completed", conclusion: "success" });
    }
    if (url.endsWith("/actions/runs/12345/jobs")) {
      return Response.json({ jobs: [{ id: 999, steps: [
        { name: "Set up job", status: "completed", conclusion: "success" },
        { name: "Run upload pipeline", status: "completed", conclusion: "success" },
      ] }] });
    }
    if (url.endsWith("/actions/jobs/999/logs")) {
      return new Response("2027-01-02T00:00:00.0000000Z Uploaded: https://www.youtube.com/watch?v=abc123XYZ\n");
    }
    return new Response(null, { status: 404 });
  });
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token", SUBMISSIONS: kv };
  const res = await worker.fetch(new Request("https://form.example/status/abcdef0123456789"), env);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Uploaded/);
  assert.match(html, /Downloading, converting and uploading/);
  assert.match(html, /View logs/);
  assert.match(html, /youtube\.com\/watch\?v=abc123XYZ/);
});

test("unknown status reference is a friendly 404", async () => {
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token", SUBMISSIONS: fakeKv() };
  const res = await worker.fetch(new Request("https://form.example/status/abcdef0123456789"), env);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /Status not found/);
});

test("expired GitHub token shows a clear banner on the form", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("Bad credentials", { status: 401 }));
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "expired", SUBMISSIONS: fakeKv() };
  const res = await worker.fetch(new Request("https://form.example/"), env);
  const html = await res.text();
  assert.match(html, /Uploads are temporarily unavailable/);
  assert.match(html, /error 401/);
  assert.match(html, /<button type="submit" disabled>/);
});

test("diagnoseFailure explains common failures in plain words", () => {
  assert.match(diagnoseFailure("Error: invalid_grant: Token has been expired"), /YouTube authorization has expired/);
  assert.match(diagnoseFailure("quotaExceeded"), /daily upload quota/);
  assert.match(diagnoseFailure("Unable to download file: 404 Not Found"), /could not be downloaded from Google Drive/);
  assert.equal(diagnoseFailure("some unrelated error"), "");
});

test("resubmitting a file whose previous run failed is allowed", async (t) => {
  const kv = fakeKv();
  kv.store.set(`dup:${DRIVE_ID}`, "abcdef0123456789");
  kv.store.set("log:abcdef0123456789", JSON.stringify({ title: "old", runId: 111 }));
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/actions/runs/111")) {
      return Response.json({ status: "completed", conclusion: "failure" });
    }
    return Response.json({ workflow_run_id: 222, html_url: "https://github.com/x/y/actions/runs/222" });
  });
  const env = { SUBMIT_PASSWORD: "test-password", GH_DISPATCH_TOKEN: "token", SUBMISSIONS: kv };
  const res = await worker.fetch(submitRequest(goodFields), env);
  assert.equal(res.status, 200);
});
