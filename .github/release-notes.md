## Portway v1.0.0

First public release of **Portway** — run local projects and share them instantly with Cloudflare quick tunnels.

### Downloads
- **Portway.exe** — single-file portable build. Download and run, no installation needed.
- **Portway-1.0.0-portable.zip** — portable ZIP. Extract anywhere and run `Portway.exe` inside.
- **SHA256SUMS.txt** — SHA-256 checksums for verifying your downloads.

### Requirements
- Windows 10/11 (64-bit)
- [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) installed — easiest via `winget install --id Cloudflare.cloudflared`

### Highlights
- Auto-detects your project's stack, start command, and port (Next.js, Vite, Astro, Django, FastAPI, Flask, static HTML, and more)
- Multi-service projects (frontend + backend) run together
- One-click Cloudflare quick tunnels with copyable `trycloudflare.com` links
- Quick tunnels for any localhost port, plus an active-ports scanner
- Live logs and persistent project list

> Portway is not code-signed yet, so Windows SmartScreen may warn on first run — choose **More info → Run anyway**.
