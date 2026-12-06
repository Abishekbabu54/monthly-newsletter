import {
  GitHubApiError,
  MAX_PHOTO_CHARACTERS,
  MAX_PHOTOS,
  createIssue,
  listIssues,
  publishIssue,
  readIssue,
} from "./publisher.mjs";

"use strict";

const $ = (id) => document.getElementById(id);
const DEFAULT_COLOR = "406f62";
const DATABASE = "monthly-edit-drafts";
const STORE = "drafts";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1400;
const MAX_TOTAL_PHOTO_CHARACTERS = 6_500_000;

const tokenField = $("token");
const state = {
  color: DEFAULT_COLOR,
  photos: [],
  imageGeneration: 0,
  processingImages: false,
  publishing: false,
  saveTimer: 0,
  deploymentGeneration: 0,
};

function messageOf(error) {
  return error instanceof GitHubApiError ? error.message : error.message || "Something went wrong.";
}

function setStatus(element, message, kind = "") {
  element.textContent = message;
  element.dataset.state = kind;
}

function token() {
  return tokenField.value.trim();
}

function openDraftDatabase() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("This browser does not support local draft storage."));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Could not open local draft storage."));
    request.onblocked = () => reject(new Error("Local draft storage is blocked by another tab."));
  });
}

async function draftRequest(mode, operation) {
  const database = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, mode);
    let result;
    try {
      const request = operation(transaction.objectStore(STORE));
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(new Error("Could not access the local draft."));
    } catch (error) {
      database.close();
      reject(error);
      return;
    }
    transaction.oncomplete = () => {
      database.close();
      resolve(result);
    };
    transaction.onerror = () => {
      database.close();
      reject(new Error("Local draft storage could not complete."));
    };
    transaction.onabort = () => {
      database.close();
      reject(new Error("Local draft storage was interrupted."));
    };
  });
}

function draftSnapshot() {
  return {
    month: $("month").value,
    title: $("title").value,
    body: $("body").value,
    color: state.color,
    photos: state.photos.map(({ alt, data }) => ({ alt, data })),
    savedAt: new Date().toISOString(),
  };
}

function queueDraftSave() {
  if (state.publishing) return;
  window.clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(async () => {
    try {
      const draft = draftSnapshot();
      if (!draft.month || (!draft.title && !draft.body && !draft.photos.length)) return;
      await draftRequest("readwrite", (store) => store.put(draft, "current"));
      setStatus($("draft-status"), `Draft autosaved on this device · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`, "success");
    } catch (error) {
      setStatus($("draft-status"), `Draft could not be saved: ${messageOf(error)}`, "error");
    }
  }, 450);
}

function deleteDraft() {
  return draftRequest("readwrite", (store) => store.delete("current"));
}

function hexFromBytes(bytes) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function averageImageColor(canvas) {
  const sample = document.createElement("canvas");
  sample.width = 24;
  sample.height = 24;
  const context = sample.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not sample this photo's colours.");
  context.drawImage(canvas, 0, 0, sample.width, sample.height);
  const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
  const sum = [0, 0, 0];
  let total = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const channels = [pixels[index], pixels[index + 1], pixels[index + 2]];
    const brightness = (channels[0] + channels[1] + channels[2]) / 3;
    const contrast = Math.max(...channels) - Math.min(...channels);
    const weight = brightness > 22 && brightness < 242 ? 1 + contrast / 50 : 0;
    if (weight) {
      channels.forEach((value, channel) => { sum[channel] += value * weight; });
      total += weight;
    }
  }
  return total ? hexFromBytes(sum.map((value) => Math.round(value / total))) : DEFAULT_COLOR;
}

function jpegBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("The browser could not compress this photo.")),
      "image/jpeg",
      0.78,
    );
  });
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function compressPhoto(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is over 25 MB.`);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error(`Could not prepare ${file.name}.`);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = await blobToBase64(await jpegBlob(canvas));
    if (!data || data.length > MAX_PHOTO_CHARACTERS) {
      throw new Error(`${file.name} is still too large after compression.`);
    }
    return { alt: "", data, color: averageImageColor(canvas), name: file.name };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function setThemeColor(hex) {
  const channels = hex.match(/../g).map((part) => Number.parseInt(part, 16));
  const accent = channels.map((channel) => Math.floor(channel * 0.44));
  const tint = channels.map((channel) => Math.floor((channel * 10 + 255 * 90) / 100));
  document.body.style.setProperty("--accent", `#${hexFromBytes(accent)}`);
  document.body.style.setProperty("--tint", `#${hexFromBytes(tint)}`);
  $("theme-swatch").style.backgroundColor = `#${hex}`;
}

function appendStoryText(container, value) {
  container.replaceChildren();
  const paragraphs = value.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  for (const paragraph of paragraphs) {
    const element = document.createElement("p");
    paragraph.split("\n").forEach((line, index) => {
      if (index) element.append(document.createElement("br"));
      element.append(document.createTextNode(line));
    });
    container.append(element);
  }
  if (!paragraphs.length) {
    const placeholder = document.createElement("p");
    placeholder.textContent = "Your writing will appear here.";
    container.append(placeholder);
  }
}

function renderPreview() {
  const month = $("month").value;
  $("preview-date").textContent = `PERSONAL JOURNAL / ${month || "YOUR MONTH"}`;
  $("preview-title").textContent = $("title").value.trim() || "Your next edition";
  appendStoryText($("preview-body"), $("body").value);
  const gallery = $("preview-photos");
  gallery.replaceChildren();
  for (const photo of state.photos) {
    const image = document.createElement("img");
    image.src = `data:image/jpeg;base64,${photo.data}`;
    image.alt = photo.alt;
    gallery.append(image);
  }
  setThemeColor(state.color);
}

function renderPhotoList() {
  const container = $("photo-list");
  container.replaceChildren();
  state.photos.forEach((photo, index) => {
    const entry = document.createElement("div");
    entry.className = "photo-entry";
    const image = document.createElement("img");
    image.src = `data:image/jpeg;base64,${photo.data}`;
    image.alt = "";
    const label = document.createElement("label");
    label.textContent = `Description for ${photo.name || `photo ${index + 1}`}`;
    const alt = document.createElement("input");
    alt.type = "text";
    alt.maxLength = 250;
    alt.required = true;
    alt.value = photo.alt;
    alt.placeholder = "Describe what readers should notice";
    alt.dataset.photoAlt = String(index);
    label.append(alt);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button-quiet";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove photo ${index + 1}`);
    remove.dataset.removePhoto = String(index);
    entry.append(image, label, remove);
    container.append(entry);
  });
}

function applyDraft(draft) {
  $("month").value = draft.month || "";
  $("title").value = draft.title || "";
  $("body").value = draft.body || "";
  state.color = draft.color || DEFAULT_COLOR;
  state.photos = (draft.photos || []).map((photo, index) => ({
    alt: photo.alt || "",
    data: photo.data,
    name: photo.name || `photo ${index + 1}`,
  }));
  renderPhotoList();
  renderPreview();
}

function updateDeploymentStatus(message, kind, month) {
  const deployment = $("deployment-status");
  deployment.replaceChildren();
  deployment.hidden = false;
  deployment.dataset.state = kind;
  deployment.append(document.createTextNode(message));
  const link = document.createElement("a");
  link.href = kind === "success"
    ? `https://abishekbabu54.github.io/monthly-newsletter/archive/${month}.html`
    : "https://github.com/Abishekbabu54/monthly-newsletter/actions";
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = kind === "success" ? "open the published edition" : "view deployment";
  deployment.append(link);
}

function wait(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function trackDeployment(month, commitSha) {
  const generation = ++state.deploymentGeneration;
  if (!commitSha) {
    updateDeploymentStatus("Saved to main. Check GitHub Actions for the Pages deployment.", "pending", month);
    return;
  }

  updateDeploymentStatus("Saved to main. Waiting for the Pages deployment…", "pending", month);
  const query = new URLSearchParams({ head_sha: commitSha, per_page: "5" });
  const url = `https://api.github.com/repos/Abishekbabu54/monthly-newsletter/actions/runs?${query}`;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    if (generation !== state.deploymentGeneration) return;
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
      const result = await response.json();
      const run = result.workflow_runs?.find((candidate) => candidate.head_sha === commitSha);
      if (run?.status === "completed") {
        if (run.conclusion === "success") {
          updateDeploymentStatus("Deployment complete. ", "success", month);
        } else {
          updateDeploymentStatus("GitHub Pages deployment failed. ", "error", month);
        }
        return;
      }
      updateDeploymentStatus(
        run ? `Pages deployment ${run.status.replaceAll("_", " ")}… ` : "Waiting for GitHub Actions to start… ",
        "pending",
        month,
      );
    } catch {
      updateDeploymentStatus(
        "Saved to main, but deployment status could not be checked automatically. ",
        "error",
        month,
      );
      return;
    }
    await wait(3000);
  }
  if (generation === state.deploymentGeneration) {
    updateDeploymentStatus("Deployment is taking longer than expected. ", "pending", month);
  }
}

async function refreshEditionList() {
  setStatus($("connection-status"), "Loading saved editions…");
  try {
    const editions = await listIssues(token());
    const select = $("saved-editions");
    select.replaceChildren(new Option("Choose a published edition", ""));
    for (const edition of editions) {
      const option = new Option(edition.month, edition.month);
      select.add(option);
    }
    $("load-selected").disabled = editions.length === 0;
    setStatus(
      $("connection-status"),
      editions.length ? `${editions.length} published edition${editions.length === 1 ? "" : "s"} found.` : "No published issues were found in issues/ yet.",
      "success",
    );
  } catch (error) {
    setStatus($("connection-status"), messageOf(error), "error");
  }
}

async function openSelectedEdition() {
  const month = $("saved-editions").value;
  if (!month) {
    setStatus($("connection-status"), "Choose an edition to open.", "error");
    return;
  }
  $("load-selected").disabled = true;
  setStatus($("connection-status"), `Loading ${month}…`);
  try {
    applyDraft(await readIssue(token(), month));
    renderPhotoList();
    queueDraftSave();
    setStatus($("connection-status"), `${month} loaded. Edit the story and publish when ready.`, "success");
    setStatus($("publish-status"), `Editing the saved ${month} edition.`);
  } catch (error) {
    setStatus($("connection-status"), messageOf(error), "error");
  } finally {
    $("load-selected").disabled = false;
  }
}

async function publishCurrentEdition(event) {
  event.preventDefault();
  if (state.processingImages) {
    setStatus($("publish-status"), "Wait for photo compression to finish.", "error");
    return;
  }
  const month = $("month").value;
  let content;
  try {
    content = createIssue({
      month,
      title: $("title").value,
      body: $("body").value,
      color: state.color,
      photos: state.photos,
    });
  } catch (error) {
    setStatus($("publish-status"), messageOf(error), "error");
    return;
  }

  window.clearTimeout(state.saveTimer);
  state.publishing = true;
  const button = $("publish");
  button.disabled = true;
  for (const field of $("issue-form").querySelectorAll("input,textarea,button")) {
    if (field !== button) field.disabled = true;
  }
  $("load-editions").disabled = true;
  $("load-selected").disabled = true;
  $("deployment-status").hidden = true;
  setStatus($("publish-status"), "Checking the repository before publishing…");
  try {
    const result = await publishIssue(token(), month, content, {
      confirmReplace: () => window.confirm(
        `An edition for ${month} is already published. Replace that month's current copy? GitHub keeps its previous version in the repository's commit history.`,
      ),
    });
    if (result.cancelled) {
      setStatus($("publish-status"), "Publishing cancelled. The published edition was not changed.");
      return;
    }
    try {
      await deleteDraft();
      setStatus($("draft-status"), "Published edition saved; local draft cleared.", "success");
    } catch (error) {
      setStatus($("draft-status"), `Published, but the local draft could not be cleared: ${messageOf(error)}`, "error");
    }
    setStatus(
      $("publish-status"),
      result.replaced ? `${month} was updated on GitHub.` : `${month} was published to GitHub.`,
      "success",
    );
    void trackDeployment(month, result.commit);
    await refreshEditionList();
  } catch (error) {
    setStatus($("publish-status"), messageOf(error), "error");
  } finally {
    state.publishing = false;
    for (const field of $("issue-form").querySelectorAll("input,textarea,button")) {
      field.disabled = false;
    }
    $("load-editions").disabled = false;
    $("load-selected").disabled = !$("saved-editions").value;
    button.disabled = false;
  }
}

async function handlePhotoSelection(event) {
  const files = [...event.target.files];
  event.target.value = "";
  if (state.photos.length + files.length > MAX_PHOTOS) {
    setStatus($("publish-status"), `Choose up to ${MAX_PHOTOS} photos.`, "error");
    return;
  }
  const generation = ++state.imageGeneration;
  state.processingImages = true;
  $("publish").disabled = true;
  setStatus($("publish-status"), "Compressing photos on this device…");
  const compressed = [];
  try {
    for (const file of files) {
      if (generation !== state.imageGeneration) return;
      compressed.push(await compressPhoto(file));
    }
    if (generation !== state.imageGeneration) return;
    const total = [...state.photos, ...compressed].reduce((size, photo) => size + photo.data.length, 0);
    if (total > MAX_TOTAL_PHOTO_CHARACTERS) {
      throw new Error("Together, these photos are too large. Remove a photo or choose smaller images.");
    }
    state.photos.push(...compressed);
    if (compressed.length) {
      const channels = compressed.map((photo) => photo.color.match(/../g).map((part) => Number.parseInt(part, 16)));
      state.color = hexFromBytes([0, 1, 2].map((channel) =>
        Math.round(channels.reduce((sum, color) => sum + color[channel], 0) / channels.length),
      ));
    }
    renderPhotoList();
    renderPreview();
    queueDraftSave();
    setStatus(
      $("publish-status"),
      compressed.length ? `${compressed.length} photo${compressed.length === 1 ? "" : "s"} compressed; matching theme applied.` : "No photos added.",
      "success",
    );
  } catch (error) {
    if (generation === state.imageGeneration) {
      setStatus($("publish-status"), messageOf(error), "error");
    }
  } finally {
    if (generation === state.imageGeneration) {
      state.processingImages = false;
      $("publish").disabled = false;
    }
  }
}

function bindEvents() {
  for (const field of [$("month"), $("title"), $("body")]) {
    field.addEventListener("input", () => {
      renderPreview();
      queueDraftSave();
    });
  }
  $("photos").addEventListener("change", handlePhotoSelection);
  $("photo-list").addEventListener("input", (event) => {
    const index = Number(event.target.dataset.photoAlt);
    if (!Number.isInteger(index) || !state.photos[index]) return;
    state.photos[index].alt = event.target.value;
    renderPreview();
    queueDraftSave();
  });
  $("photo-list").addEventListener("click", (event) => {
    const index = Number(event.target.dataset.removePhoto);
    if (!Number.isInteger(index) || !state.photos[index]) return;
    state.photos.splice(index, 1);
    renderPhotoList();
    renderPreview();
    queueDraftSave();
  });
  $("load-editions").addEventListener("click", refreshEditionList);
  $("load-selected").addEventListener("click", openSelectedEdition);
  $("issue-form").addEventListener("submit", publishCurrentEdition);
  $("clear-token").addEventListener("click", () => {
    tokenField.value = "";
    setStatus($("connection-status"), "Token cleared from this page.");
  });
  $("restore-draft").addEventListener("click", async () => {
    try {
      const draft = await draftRequest("readonly", (store) => store.get("current"));
      if (!draft) throw new Error("The saved local draft is no longer available.");
      applyDraft(draft);
      $("restore-prompt").hidden = true;
      setStatus($("draft-status"), "Local draft restored.", "success");
    } catch (error) {
      setStatus($("draft-status"), `Draft could not be restored: ${messageOf(error)}`, "error");
    }
  });
  $("discard-draft").addEventListener("click", async () => {
    try {
      await deleteDraft();
      $("restore-prompt").hidden = true;
      setStatus($("draft-status"), "Local draft discarded.");
    } catch (error) {
      setStatus($("draft-status"), `Draft could not be discarded: ${messageOf(error)}`, "error");
    }
  });
  window.addEventListener("pagehide", () => { tokenField.value = ""; });
}

async function initialize() {
  const now = new Date();
  $("month").value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  renderPreview();
  bindEvents();
  try {
    const draft = await draftRequest("readonly", (store) => store.get("current"));
    if (draft) $("restore-prompt").hidden = false;
  } catch (error) {
    setStatus($("draft-status"), `Local drafts are unavailable: ${messageOf(error)}`, "error");
  }
}

initialize().catch((error) => {
  setStatus($("publish-status"), `The publishing desk could not start: ${messageOf(error)}`, "error");
});
