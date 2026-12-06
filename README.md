# The Monthly Edit

A personal monthly journal and newsletter, generated as a static site by a dependency-free Rust program and hosted on GitHub Pages. The public homepage is always the newest published edition; a year-and-month archive keeps every issue easy to revisit. A separate writing desk publishes directly to this repository through GitHub's Contents API.

## Public site

- Latest edition: <https://abishekbabu54.github.io/monthly-newsletter/>
- Archive, grouped by year and month: <https://abishekbabu54.github.io/monthly-newsletter/archive/>
- Publishing dashboard: <https://abishekbabu54.github.io/monthly-newsletter/editor.html>

The public pages are generated from `issues/*.issue`. The editor is a static browser page; there is no server, database, framework, or GitHub Actions token involved in publishing.

## Publish a monthly edition

1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new).
   - Resource owner: `Abishekbabu54`
   - Repository access: **Only select repositories** → `monthly-newsletter`
   - Repository permissions: **Contents: Read and write**
   - No Actions, workflow, organization, or other repository permissions are needed.
2. Open the [publishing dashboard](https://abishekbabu54.github.io/monthly-newsletter/editor.html) and paste the token. It is held in the current page only, is not included in local drafts, and is cleared when you clear it or leave the page. Never paste the token into an issue, commit, message, or public page. Revoke it from GitHub settings when it is no longer needed.
3. Use **Load editions** to browse saved months. Select an edition and choose **Open edition** to edit it, or enter a new month and write a new issue. The preview updates as you type.
4. Add up to six photos. The dashboard resizes and compresses them in your browser and chooses a matching theme. Add an accessible description for each photo.
5. Press **Publish this edition**. A new month creates `issues/YYYY-MM.issue` on `main` through the GitHub Contents API. If that month already exists, the dashboard asks before replacing it. The update is a new Git commit; previous versions remain in the repository's history, and other months are untouched.
6. GitHub Actions tests and rebuilds the site. The dashboard checks the public workflow status without adding Actions permission to your token. Once the workflow succeeds, the new edition appears in the archive and, if it is the newest month, on the homepage.

The browser autosaves writing and compressed photos to IndexedDB on that device only. On a later visit, choose whether to restore or discard the draft. The token is never autosaved. Published issues, including photos and story text, are public because this repository and Pages site are public; do not publish private information.

## Existing issue compatibility

The generator continues to read the original issue format: month, title, photo description, theme color, one optional JPEG encoded as base64, and the story text. New editions use the same file extension and month-based filename, with a version marker and description/data pairs for up to six photos. Existing monthly editions are not migrated or rewritten.

## Local development

Install Rust and Node.js 20 or later, then run:

```sh
cargo test
node --test tests/publisher.test.mjs
cargo run --release
python3 -m http.server 8000 --directory dist
```

Open <http://localhost:8000/> for the generated public homepage or <http://localhost:8000/editor.html> for the dashboard. The Contents API publisher targets this repository's `main` branch, so local work should use mock API tests rather than a real token.

`dist/` is regenerated on every build. Edit `assets/` and `issues/`, not generated output. Pushing to `main` runs `.github/workflows/pages.yml`, tests the Rust generator and publishing API module, then deploys `dist/` to GitHub Pages.

## Project structure

- `src/main.rs`: validates legacy and current issue files, writes photo assets, latest issue, and grouped archive pages.
- `assets/editor.html`: separate publishing dashboard.
- `assets/dashboard.js`: live preview, photo compression, local drafts, and publishing UI.
- `assets/publisher.mjs`: GitHub Contents API operations and issue-format parsing/serialization.
- `assets/site.js` / `assets/style.css`: theme toggle, responsive editorial layout, and dark mode.
- `issues/`: one edition per month.
- `tests/publisher.test.mjs`: API publishing, replacement confirmation, old-format compatibility, and loading tests.
- `.github/workflows/pages.yml`: validation and GitHub Pages deployment.
