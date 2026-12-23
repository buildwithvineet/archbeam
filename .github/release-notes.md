## Archbeam v1.2.0

Archbeam is the new name for this app — same app, same features, new
identity. If you have the previous version installed, updating will
carry your projects and settings over and clean up the old install
automatically.

### Downloads

- **Archbeam-Setup-1.2.0.exe** — installer (recommended). Installs Archbeam
  with shortcuts and an uninstaller.
- **Archbeam.exe** — single-file portable build. Download and run, no
  installation needed.
- **Archbeam-1.2.0-portable.zip** — portable ZIP. Extract anywhere and run
  `Archbeam.exe` inside.
- **Archbeam-1.2.0-manifest.json / Archbeam-1.2.0-delta.zip** — used by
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
