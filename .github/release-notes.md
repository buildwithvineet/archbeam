## Portway v1.1.2

A small update about updating: Portway now downloads only what changed,
installs silently, and reopens itself — plus a single-window guarantee
and a leaner download.

### What's new

- **Delta updates** — installed copies no longer download the full
  installer for every release. Portway compares its files against the
  release manifest and downloads only the changed app files (typically
  a few MB), SHA-256 verified like everything else. If the Electron
  runtime changed, or you're on a portable build, it falls back to the
  full installer automatically.
- **Silent update + auto-restart** — one "Restart to update" click:
  Portway closes, updates with no installer window, and reopens itself.
  If anything fails, your previous version is restored and Portway
  tells you on next start.
- **One window only** — opening Portway again focuses the existing
  window (including from the tray) instead of opening a second one.
- **Taskbar identity** — exe metadata and app identity are forced to
  "Portway" everywhere, so the taskbar right-click menu shows Portway
  with its icon, not "Electron". (If you pinned an older build, unpin
  and re-pin once so Windows drops its cached identity.)
- **Leaner download** — unused Electron language files are no longer
  bundled; the app itself is unchanged.
- Configure dialog alignment fix.

Everything from v1.1.1 is still here: local-only panel state,
sensitive-file blocking, password lockout, stop-all-tunnels, verified
downloads, dark UI, one-click cloudflared install, password-protected
links, your own domain, QR sharing, and automatic stack detection.

### Downloads

- **Portway-Setup-1.1.2.exe** — installer (recommended). Installs Portway
  with shortcuts and an uninstaller.
- **Portway.exe** — single-file portable build. Download and run, no
  installation needed.
- **Portway-1.1.2-portable.zip** — portable ZIP. Extract anywhere and run
  `Portway.exe` inside.
- **Portway-1.1.2-manifest.json / Portway-1.1.2-delta.zip** — used by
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
