## Archbeam v1.2.1

Small fix release: the in-app update check now follows GitHub
redirects, so checking for updates keeps working after repository
renames. If you are still on the previous name's build and its update
check errors, download the installer below once manually — your
projects and settings carry over automatically.

### Downloads

- **Archbeam-Setup-1.2.1.exe** — installer (recommended). Installs Archbeam
  with shortcuts and an uninstaller.
- **Archbeam.exe** — single-file portable build. Download and run, no
  installation needed.
- **Archbeam-1.2.1-portable.zip** — portable ZIP. Extract anywhere and run
  `Archbeam.exe` inside.
- **Archbeam-1.2.1-manifest.json / Archbeam-1.2.1-delta.zip** — used by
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
