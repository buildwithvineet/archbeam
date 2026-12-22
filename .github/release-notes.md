## Portway v1.1.1

A safety and polish update: clearer tunnel state, sensitive files blocked
by default, password lockout, verified downloads, and Portway finally
showing its own name and icon everywhere in Windows.

### What's new

- **Local-only panel** — starting a project now shows its localhost link
  first ("Local only — only on this PC"), with the Password protect / Own
  domain / Block sensitive files toggles right there. Creating a public
  link updates the same panel; closing the tunnel returns it to the
  localhost state. Project-running and tunnel-live are separate badges,
  and the panel, sidebar and top bar always agree.
- **Sensitive files blocked** — a guard proxy always fronts every tunnel
  and refuses `.env` files, `.git`/`.svn` internals and private keys
  (including percent-encoded variants) with a plain 404. On by default,
  remembered per project, and toggleable live without restarting the
  tunnel. Your site itself runs exactly as before — browsers never ask
  for those files.
- **Password lockout** — 5 wrong password guesses lock the login, with an
  escalating timer (30s → 1m → 5m → 15m). The login page shows the wait.
- **Stop all tunnels** — when two or more tunnels are live, one button in
  the top bar closes every public link at once. Projects keep running
  locally.
- **Verified downloads** — cloudflared installs/updates and Portway
  self-updates are SHA-256 checked against the checksums published with
  the official GitHub release before anything runs; a mismatch is deleted
  and refused. Settings → Updates gains a **Verify download** button.
- **Proper Windows identity** — the app now embeds the Portway icon and
  product metadata, so the taskbar, right-click menu, Start search,
  shortcuts and Settings → Apps all say "Portway" with the Portway icon
  instead of "Electron".

Everything from v1.1.0 is still here: dark UI, one-click cloudflared
install, password-protected links, your own domain (named tunnels), QR
sharing, smarter running-ports list, tray + close warning, and automatic
detection for Next.js, Vite, Astro, Django, FastAPI, Flask, static HTML
and more.

### Downloads

- **Portway-Setup-1.1.1.exe** — installer (recommended). Installs Portway
  with shortcuts and an uninstaller.
- **Portway.exe** — single-file portable build. Download and run, no
  installation needed.
- **Portway-1.1.1-portable.zip** — portable ZIP. Extract anywhere and run
  `Portway.exe` inside.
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
