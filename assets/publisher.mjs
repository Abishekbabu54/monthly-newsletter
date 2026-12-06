export const REPOSITORY = Object.freeze({
  owner: "Abishekbabu54",
  name: "monthly-newsletter",
  branch: "main",
});

export const MAX_PHOTOS = 6;
export const MAX_PHOTO_CHARACTERS = 4_000_000;
export const MAX_ISSUE_CHARACTERS = 8_000_000;

const API_ROOT = `https://api.github.com/repos/${REPOSITORY.owner}/${REPOSITORY.name}`;
const ISSUE_NAME = /^\d{4}-(0[1-9]|1[0-2])\.issue$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class GitHubApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

function assertToken(token) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Enter a fine-grained token for this repository.");
  }
}

function headers(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token.trim()}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function request(url, token, fetchImpl, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    headers: { ...headers(token), ...options.headers },
  });
  if (!response.ok) {
    const message = {
      401: "GitHub rejected the token. Check it and its expiration.",
      403: "GitHub denied access. Give this token Contents read and write permission for this repository.",
      404: "The issue or repository was not found. Check repository access and the main branch.",
      409: "GitHub found a conflict. Reload the issue list and try again.",
      422: "GitHub could not save this issue. It may have changed; reload the saved editions before retrying.",
    }[response.status] || `GitHub returned an error (${response.status}).`;
    throw new GitHubApiError(response.status, message);
  }
  return response;
}

function bytesFromBase64(encoded) {
  const binary = atob(encoded.replace(/\s/g, ""));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function textFromBase64(encoded) {
  return new TextDecoder().decode(bytesFromBase64(encoded));
}

function validateJpeg(data) {
  if (!data || data.length > MAX_PHOTO_CHARACTERS || data.length % 4 !== 0) {
    throw new Error("A photo has invalid or oversized JPEG data.");
  }
  const bytes = bytesFromBase64(data);
  if (
    bytes.length < 4
    || bytes[0] !== 0xff
    || bytes[1] !== 0xd8
    || bytes[2] !== 0xff
    || bytes.at(-2) !== 0xff
    || bytes.at(-1) !== 0xd9
  ) {
    throw new Error("A photo is not a valid JPEG.");
  }
}

function base64FromText(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function parseIssue(raw) {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length < 6) throw new Error("This issue file is incomplete.");

  const [month, title, legacyAlt, color, photoField] = lines;
  if (!MONTH.test(month) || !title.trim() || !/^[\da-f]{6}$/i.test(color)) {
    throw new Error("This issue file has invalid month, title, or theme data.");
  }

  let offset = 5;
  const photos = [];
  const photoMatch = /^@photos-v1:(\d+)$/.exec(photoField);
  if (photoMatch) {
    const count = Number(photoMatch[1]);
    if (count > MAX_PHOTOS) throw new Error("This issue file contains too many photos.");
    for (let index = 0; index < count; index += 1) {
      const alt = lines[offset++];
      const data = lines[offset++];
      if (!alt?.trim() || !data) throw new Error("This issue file has incomplete photo data.");
      validateJpeg(data);
      photos.push({ alt, data });
    }
  } else if (photoField) {
    validateJpeg(photoField);
    photos.push({ alt: legacyAlt, data: photoField });
  }

  const body = lines.slice(offset).join("\n");
  if (!body.trim()) throw new Error("This issue file has no story text.");
  if (photos.some((photo) => !photo.alt.trim())) {
    throw new Error("A photo in this issue is missing its description.");
  }
  return { month, title, color, photos, body };
}

export function createIssue({ month, title, color, photos, body }) {
  if (!MONTH.test(month)) throw new Error("Choose a valid month.");
  if (!title.trim() || !body.trim()) throw new Error("Add a title and story text.");
  if (!/^[\da-f]{6}$/i.test(color)) throw new Error("The theme color is invalid.");
  if (photos.length > MAX_PHOTOS) throw new Error(`Use no more than ${MAX_PHOTOS} photos.`);
  for (const photo of photos) {
    if (!photo.alt.trim() || !photo.data) {
      throw new Error("Add a description for every photo.");
    }
    validateJpeg(photo.data);
  }
  const clean = (value) => value.replace(/[\r\n]/g, " ").trim();
  const fields = [
    month,
    clean(title),
    "",
    color.toLowerCase(),
    `@photos-v1:${photos.length}`,
    ...photos.flatMap((photo) => [clean(photo.alt), photo.data]),
    body.trim(),
  ];
  const issue = `${fields.join("\n")}\n`;
  if (issue.length > MAX_ISSUE_CHARACTERS) {
    throw new Error("The compressed issue is too large to publish. Remove or resize photos.");
  }
  return issue;
}

export async function listIssues(token, fetchImpl = globalThis.fetch) {
  assertToken(token);
  const response = await request(`${API_ROOT}/contents/issues?ref=${REPOSITORY.branch}`, token, fetchImpl);
  const entries = await response.json();
  return entries
    .filter((entry) => entry.type === "file" && ISSUE_NAME.test(entry.name))
    .map((entry) => ({ month: entry.name.slice(0, 7), name: entry.name }))
    .sort((a, b) => b.month.localeCompare(a.month));
}

export async function readIssue(token, month, fetchImpl = globalThis.fetch) {
  assertToken(token);
  if (!MONTH.test(month)) throw new Error("Choose a valid month to load.");
  const path = `issues/${month}.issue`;
  const response = await request(
    `${API_ROOT}/contents/${path}?ref=${REPOSITORY.branch}`,
    token,
    fetchImpl,
  );
  const file = await response.json();
  let raw;
  if (file.content) {
    raw = textFromBase64(file.content);
  } else if (file.download_url) {
    const download = await fetchImpl(file.download_url);
    if (!download.ok) throw new GitHubApiError(download.status, "Could not download the saved issue.");
    raw = await download.text();
  } else {
    throw new Error("GitHub returned an issue without its contents.");
  }
  const issue = parseIssue(raw);
  if (issue.month !== month) {
    throw new Error("The saved issue month does not match its filename.");
  }
  return issue;
}

export async function publishIssue(token, month, content, {
  fetchImpl = globalThis.fetch,
  confirmReplace = () => true,
} = {}) {
  assertToken(token);
  if (!MONTH.test(month)) throw new Error("Choose a valid month to publish.");
  if (content.length > MAX_ISSUE_CHARACTERS) {
    throw new Error("The issue is too large to publish. Remove or resize photos.");
  }
  if (parseIssue(content).month !== month) {
    throw new Error("The issue month does not match the selected filename.");
  }
  const path = `issues/${month}.issue`;
  const url = `${API_ROOT}/contents/${path}`;
  let sha;
  const existingResponse = await fetchImpl(`${url}?ref=${REPOSITORY.branch}`, {
    headers: headers(token),
  });
  if (existingResponse.ok) {
    const existing = await existingResponse.json();
    if (!confirmReplace(existing)) return { cancelled: true };
    sha = existing.sha;
  } else if (existingResponse.status !== 404) {
    const message = {
      401: "GitHub rejected the token. Check it and its expiration.",
      403: "GitHub denied access. Give this token Contents read and write permission for this repository.",
      409: "GitHub found a conflict. Reload the issue list and try again.",
    }[existingResponse.status] || `GitHub returned an error (${existingResponse.status}).`;
    throw new GitHubApiError(existingResponse.status, message);
  }

  const payload = {
    message: `${sha ? "Update" : "Publish"} newsletter ${month}`,
    content: base64FromText(content),
    branch: REPOSITORY.branch,
  };
  if (sha) payload.sha = sha;
  const response = await request(url, token, fetchImpl, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  return { cancelled: false, commit: result.commit?.sha, replaced: Boolean(sha) };
}
