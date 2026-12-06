import test from "node:test";
import assert from "node:assert/strict";
import {
  GitHubApiError,
  createIssue,
  listIssues,
  parseIssue,
  publishIssue,
  readIssue,
} from "../assets/publisher.mjs";

const TOKEN = "test-token-never-persisted";
const text = (value) => Buffer.from(value, "utf8").toString("base64");
const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  async json() { return body; },
  async text() { return body; },
});

test("lists saved monthly issues in descending order and ignores unrelated files", async () => {
  const issues = await listIssues(TOKEN, async (url, options) => {
    assert.match(url, /contents\/issues\?ref=main$/);
    assert.equal(options.headers.Authorization, `Bearer ${TOKEN}`);
    return response(200, [
      { type: "file", name: "2025-11.issue" },
      { type: "file", name: "2026-03.issue" },
      { type: "file", name: "notes.md" },
      { type: "dir", name: "2024-01.issue" },
      { type: "file", name: "2026-13.issue" },
    ]);
  });
  assert.deepEqual(issues, [
    { month: "2026-03", name: "2026-03.issue" },
    { month: "2025-11", name: "2025-11.issue" },
  ]);
});

test("reads both the existing single-photo issue format and new multi-photo issues", async () => {
  const legacy = [
    "2025-04",
    "Café by the sea",
    "A cup by the water",
    "406f62",
    "/9j/2Q==",
    "A lovely day.",
    "",
  ].join("\n");
  const oldIssue = await readIssue(TOKEN, "2025-04", async () =>
    response(200, { content: text(legacy) }));
  assert.equal(oldIssue.title, "Café by the sea");
  assert.deepEqual(oldIssue.photos, [{ alt: "A cup by the water", data: "/9j/2Q==" }]);

  const newIssue = createIssue({
    month: "2026-03",
    title: "A small collection",
    color: "406f62",
    photos: [
      { alt: "A window in morning light", data: "/9j/2Q==" },
      { alt: "A path through the trees", data: "/9j/2Q==" },
    ],
    body: "A story worth keeping.",
  });
  const parsed = parseIssue(newIssue);
  assert.equal(parsed.photos.length, 2);
  assert.equal(parsed.photos[1].alt, "A path through the trees");
  assert.equal(parsed.body, "A story worth keeping.");
});

test("rejects malformed photo data and issue-month mismatches", async () => {
  assert.throws(() => createIssue({
    month: "2026-03",
    title: "Bad photo",
    color: "406f62",
    photos: [{ alt: "Not a JPEG", data: "AAAA" }],
    body: "A story.",
  }), /valid JPEG/);

  const mismatched = [
    "2025-04",
    "Café by the sea",
    "A cup by the water",
    "406f62",
    "/9j/2Q==",
    "A lovely day.",
  ].join("\n");
  await assert.rejects(
    readIssue(TOKEN, "2025-05", async () => response(200, { content: text(mismatched) })),
    /does not match its filename/,
  );
});

test("creates a new issue through Contents API without replacing another month", async () => {
  const raw = createIssue({
    month: "2026-04",
    title: "Spring notes",
    color: "406f62",
    photos: [],
    body: "A walk after the rain.",
  });
  const calls = [];
  const result = await publishIssue(TOKEN, "2026-04", raw, {
    async fetchImpl(url, options = {}) {
      calls.push({ url, options });
      if (!options.method) return response(404, {});
      return response(201, { commit: { sha: "abc123" } });
    },
  });
  assert.equal(result.replaced, false);
  assert.equal(result.commit, "abc123");
  const [lookup, publish] = calls;
  assert.match(lookup.url, /2026-04\.issue\?ref=main$/);
  assert.equal(publish.options.method, "PUT");
  assert.equal(publish.options.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(publish.options.headers["Content-Type"], "application/json");
  const payload = JSON.parse(publish.options.body);
  assert.equal(payload.branch, "main");
  assert.equal("sha" in payload, false);
  assert.equal(Buffer.from(payload.content, "base64").toString("utf8"), raw);
});

test("requires confirmation and uses the existing blob SHA when replacing an edition", async () => {
  const raw = createIssue({
    month: "2026-04",
    title: "Revised spring notes",
    color: "406f62",
    photos: [],
    body: "A better version.",
  });
  let puts = 0;
  const fetchImpl = async (_url, options = {}) => {
    if (!options.method) return response(200, { sha: "previous-version" });
    puts += 1;
    return response(200, { commit: { sha: "next-version" } });
  };
  const cancelled = await publishIssue(TOKEN, "2026-04", raw, {
    fetchImpl,
    confirmReplace: () => false,
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(puts, 0);

  const saved = await publishIssue(TOKEN, "2026-04", raw, {
    fetchImpl,
    confirmReplace: () => true,
  });
  assert.equal(saved.replaced, true);
  assert.equal(puts, 1);
});

test("loads large issue bodies from their public download URL without sending the token there", async () => {
  const raw = createIssue({
    month: "2026-05",
    title: "A longer story",
    color: "406f62",
    photos: [],
    body: "A story from the archive.",
  });
  let downloadHeaders;
  const issue = await readIssue(TOKEN, "2026-05", async (url, options = {}) => {
    if (url.startsWith("https://api.github.com/")) {
      return response(200, { content: "", download_url: "https://raw.githubusercontent.com/example.issue" });
    }
    downloadHeaders = options.headers;
    return response(200, raw);
  });
  assert.equal(issue.title, "A longer story");
  assert.equal(downloadHeaders, undefined);
});

test("reports token permission errors without leaking response data", async () => {
  await assert.rejects(
    listIssues(TOKEN, async () => response(403, { message: TOKEN })),
    (error) => error instanceof GitHubApiError
      && error.message.includes("Contents read and write")
      && !error.message.includes(TOKEN),
  );
});
