# The Monthly Edit

A personal monthly newsletter with a zero-dependency Rust static generator, a browser editor, photo-based automatic themes and GitHub Pages deployment. The published pages use plain HTML and CSS with no JavaScript; only the editor uses JavaScript to resize a photo and export an issue. No database, backend or access tokens.

## First deployment

1. Choose a GitHub repository name, such as `monthly-newsletter`. The commands below create the repository for you.
2. From this extracted folder, run the commands below. Install Rust from https://rustup.rs/ and Git/GitHub CLI if needed. GitHub CLI login is performed locally, never in the website.

```sh
git init -b main
git add .
git commit -m "Create monthly newsletter"
gh auth login
gh repo create monthly-newsletter --public --source=. --remote=origin --push
```

Alternatively, if you already created the empty repo, replace the last command with `git remote add origin https://github.com/YOUR_USERNAME/monthly-newsletter.git` and `git push -u origin main`.

3. Open the repository → Settings → Pages → Build and deployment → Source → GitHub Actions. If the first workflow ran before Pages was enabled, open Actions → Publish newsletter → Run workflow.
4. Open the URL shown in the successful deployment (typically `https://YOUR_USERNAME.github.io/monthly-newsletter/`).

## Publish each month (no code)

1. Open your published website → Editor (or open `assets/editor.html` locally).
2. Choose month, write a title and updates, select a cover photo and add its accessible description. The editor resizes the image to a maximum 1400 pixels on its longest edge, compresses to JPEG and samples its colours. The Rust generator creates a dark accent and a pale background for readability.
3. Download the `.issue` file. Open your repository's `issues/` folder → Add file → Upload files → select the exported file → Commit changes to main. If you have branch protection, use a pull request instead.
4. The workflow rebuilds the latest edition and all archive pages automatically. To change an existing month, replace its file with a newly exported issue of the same month. The demo December 2026 issue is sample content; remove or replace it before going live.

The editor is public but has no write privileges and requests no GitHub credentials. You must sign into GitHub and have repository write access to publish. Everything committed to a public repository, including image data and drafts, becomes public; do not upload private information. There is no email delivery or subscriber management. Photos are optional; this starter supports one cover photo per month, with plain-text paragraphs.

## Local development

```sh
cargo test
cargo run --release
python3 -m http.server 8000 --directory dist
```

Open http://localhost:8000/. `dist/` is regenerated at every build; make changes to `assets/` and `issues/` instead. The generator uses the newest YYYY-MM edition as the home page; the archive includes all months. All paths are relative, so the site works below a GitHub Pages repository path.

## Structure

- `src/main.rs`: dependency-free Rust static generator, issue validation, palette and safe HTML rendering.
- `assets/editor.html`: browser form, photo compression and issue download.
- `assets/style.css`: responsive editorial design.
- `issues/`: one issue file per month; photo is included inside the file as JPEG base64, then extracted during the build.
- `.github/workflows/pages.yml`: tests, build and Pages deployment.

The local compiler was not available in the creation environment. Run `cargo test` or check the GitHub Actions build before using this in production. No deployed website or memory benchmark is claimed.
