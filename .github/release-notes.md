## Portway v1.1.3

Minor patches.

- Password protection now requires a password: creating a public link
  with the toggle on but no password set is blocked with a clear alert,
  and the password stays viewable (show/hide + copy) in the panel while
  the link is live.
- The tunnel login page shows how many attempts remain after a wrong
  password, and the lockout timer counts down live.
- Small text (placeholders, localhost links, commands) is slightly
  larger and easier to read in dark mode.

### Downloads

- **Portway-Setup-1.1.3.exe** — installer (recommended). Installs Portway
  with shortcuts and an uninstaller.
- **Portway.exe** — single-file portable build. Download and run, no
  installation needed.
- **Portway-1.1.3-portable.zip** — portable ZIP. Extract anywhere and run
  `Portway.exe` inside.
- **Portway-1.1.3-manifest.json / Portway-1.1.3-delta.zip** — used by
  Portway's in-app delta updater; you don't need to download these.
- **SHA256SUMS.txt** — SHA-256 checksums for verifying your downloads.

### Requirements

- Windows 10/11 (64-bit)
- cloudflared — installed automatically by Portway on first run (or install
  it yourself with `winget install --id Cloudflare.cloudflared`)
- Your project's runtime (Node.js, Python, …)
- A free Cloudflare account only if you want to share on your own domain

> Portway is not code-signed yet, so Windows SmartScreen may warn on first
> run — choose **More info → Run anyway**. You can verify your download
> against `SHA256SUMS.txt` above.

Portway is free and open source under the MIT license, and is not affiliated
with Cloudflare.
