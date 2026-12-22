## Portway v1.1.0

A new look and the biggest feature update yet: **Portway** still runs your
local projects and shares them instantly — now with a redesigned dark UI,
password-protected links, your own domain, and zero manual cloudflared
setup.

### What's new

- **New dark UI** — a ground-up redesign built around your projects, running
  ports, and live links.
- **One-click cloudflared install** — no manual setup: if cloudflared isn't
  on your PC, Portway installs it for you on first run, and you can update
  cloudflared from inside the app.
- **Password-protected links** — put a password in front of a public link;
  visitors get a login page before they reach your app. Protection runs as a
  local proxy on your PC, so the password never leaves your machine except
  when a visitor logs in through the tunnel.
- **Your own domain (named tunnels)** — log in to Cloudflare from inside
  Portway, create a tunnel, pick a hostname like `demo.yourdomain.com`, and
  Portway routes the DNS. Needs a free Cloudflare account with your domain
  on Cloudflare; quick tunnels still need no account at all.
- **QR code share** — every live link gets a QR code, so you can open it on
  your phone with a quick scan.
- **Smarter running-ports list** — installed apps and MCP servers are hidden,
  so the list shows your dev servers instead of every listening process.
- **Close warning + system tray** — Portway warns you before closing while
  tunnels are live, and can sit in the tray while you work.
- **In-app update check** — new versions are offered from GitHub Releases
  right inside the app.

Everything from v1.0.0 is still here: automatic detection for Next.js, Vite,
Astro, Django, FastAPI, Flask, static HTML and more; multi-service projects;
one-click `trycloudflare.com` quick tunnels for any project or localhost
port; live logs; and a persistent project list.

### Downloads

- **Portway-Setup-1.1.0.exe** — installer (recommended). Installs Portway
  with shortcuts and an uninstaller.
- **Portway.exe** — single-file portable build. Download and run, no
  installation needed.
- **Portway-1.1.0-portable.zip** — portable ZIP. Extract anywhere and run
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
