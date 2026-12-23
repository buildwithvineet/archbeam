## Archbeam v1.2.2

Fix release: "Restart to update" is now reliable — Archbeam confirms
the update helper is running before it closes, retries relaunching
after the update, and writes an `update.log` in its data folder if
anything goes wrong. If a previous in-app update closed Archbeam
without updating, download the installer below once manually — your
projects and settings carry over automatically.

### Downloads

- **Archbeam-Setup-1.2.2.exe** — installer (recommended). Installs Archbeam
  with shortcuts and an uninstaller.
- **Archbeam.exe** — single-file portable build. Download and run, no
  installation needed.
- **Archbeam-1.2.2-portable.zip** — portable ZIP. Extract anywhere and run
  `Archbeam.exe` inside.
- **Archbeam-1.2.2-manifest.json / Archbeam-1.2.2-delta.zip** — used by
  Archbeam's in-app delta updater; you don't need to download these.
- **SHA256SUMS.txt** — SHA-256 checksums for verifying your downloads.

### Requirements

- Windows 10/11 (64-bit)
- cloudflared — installed automatically by Archbeam on first run (or install
  it yourself with `winget install --id Cloudflare.cloudflared`)
- Your project's runtime (Node.js, Python, …)
- A free Cloudflare account only if you want to share on your own domain

> Archbeam is not code-signed yet, so Windows SmartScreen may warn on first
> run — choose **More info → Run anyway**. You can verify your download
> against `SHA256SUMS.txt` above.

Archbeam is free and open source under the MIT license, and is not affiliated
with Cloudflare.
