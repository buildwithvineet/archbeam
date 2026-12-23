# Archbeam

**Run local projects. Share them instantly.**

🌐 Website: https://buildwithvineet.github.io/archbeam/

![Archbeam running a project with an active Cloudflare tunnel](docs/assets/screenshot-main.png)

Archbeam is a Windows desktop app that takes the friction out of demoing work
in progress. Point it at a project folder and it detects your stack, start
command, and port automatically. Hit **Run**, then **Create Cloudflare
tunnel**, and you get a public `https://….trycloudflare.com` link you can
send to anyone — no deployment, no port forwarding, and no Cloudflare
account needed for a quick link.

Already have something running? Archbeam can also tunnel any localhost port
directly, scan your machine for running dev servers, protect a link with a
password, share it as a QR code, or — with a free Cloudflare account — put
it on your own domain.

## Download

Grab the latest build from the
[**Releases**](https://github.com/buildwithvineet/archbeam/releases) page.
The current release is **v1.2.0**, on top of
v1.1.2's small delta updates that install silently and restart the
app, a single-window guarantee, and a leaner download, and v1.1.1's
local-only panel state, sensitive-file
blocking, password lockout, stop-all-tunnels, SHA-256 verified downloads,
and a proper Windows name/icon, and the v1.1.0 dark UI, one-click
cloudflared install, password-protected links, own-domain tunnels, QR
sharing, and in-app update checks.

| File | What it is |
| --- | --- |
| `Archbeam-Setup-<version>.exe` | Installer (recommended) — installs Archbeam with shortcuts and an uninstaller |
| `Archbeam.exe` | Single-file portable build — just download and run, no installation |
| `Archbeam-<version>-portable.zip` | Portable ZIP — extract anywhere and run `Archbeam.exe` inside |
| `SHA256SUMS.txt` | SHA-256 checksums for verifying your download |

> **Note:** Archbeam is not code-signed yet, so Windows SmartScreen may warn
> you the first time you run it. Choose **More info → Run anyway**. You can
> verify the download against `SHA256SUMS.txt` on the release page.

## Requirements

- **Windows 10/11 (64-bit)**
- **cloudflared** — Archbeam installs it for you automatically on first run
  (and can update it from inside the app), so there's nothing to set up
  manually. If you'd rather install it yourself, Archbeam will use your
  copy:

  ```powershell
  winget install --id Cloudflare.cloudflared
  ```

- Whatever runtime your own project needs (Node.js, Python, etc.) — Archbeam
  runs your project's normal start command.
- A free Cloudflare account **only** if you want to share on your own
  domain (named tunnels). Quick tunnels need no account at all.

## Quick start

1. Open Archbeam and click **Open a local project folder**.
2. Archbeam inspects the folder and pre-fills the stack, port, and start
   command. Adjust anything if needed, then **Save & run**.
3. Watch your project's output in the built-in log viewer.
4. Click **Create Cloudflare tunnel**. Archbeam starts your project if it
   isn't running, launches `cloudflared`, and shows your public
   `trycloudflare.com` URL with copy/open actions.
5. Share the link — or show the **QR code** and scan it with your phone.
   Click **Stop** when you're done; Archbeam terminates the tunnel and your
   project processes cleanly.

### Just need a tunnel for something already running?

- Type a port (`3000`) or a localhost URL (`http://localhost:5173`) into the
  quick-tunnel box and create a tunnel instantly.
- Or use the running-ports list to see what's already listening on your
  machine and tunnel it in one click. The list is filtered to dev servers —
  installed apps and MCP servers are hidden so they don't clutter it.

### Password-protect a link

Turn on password protection before sharing and set a password.
Visitors get a login page first and only reach your app after entering it;
repeated wrong guesses trigger an escalating lockout (30s → 1m → 5m → 15m).
See [How it works](#how-it-works) for what's happening under the hood.

### Share on your own domain (named tunnels)

Want `demo.yourdomain.com` instead of a random `trycloudflare.com` URL?
That uses a Cloudflare *named tunnel*:

1. Make sure your domain is added to a (free) Cloudflare account.
2. In Archbeam, log in to Cloudflare — this opens Cloudflare's own login
   flow in your browser and authorizes `cloudflared` on your machine.
3. Create a tunnel and give it a name.
4. Pick the hostname you want to share on (for example
   `demo.yourdomain.com`) and the local port it should point at.
5. Archbeam routes the DNS for that hostname through the tunnel. Start the
   tunnel and your project is live on your domain; the hostname stays the
   same every time you start it.

### Updates

Archbeam checks GitHub Releases for new versions and offers the update
inside the app. Installed copies download only the changed app files
(a few MB) when possible, then close, update silently and reopen;
portable builds and runtime changes use the full installer. Downloaded
updates (and cloudflared itself) are SHA-256
verified against the checksums published with the official release before
they run; Settings → Updates also has a **Verify download** button to
re-check a downloaded file. You can always download the latest build
yourself from the
[Releases](https://github.com/buildwithvineet/archbeam/releases) page
instead.

## Features

- **Automatic project detection** — stack, package manager (npm / yarn /
  pnpm / bun), start command, and default port are inferred from your
  folder.
- **Multi-service projects** — monorepo layouts like `frontend` + `backend`,
  `client` + `server`, `web` + `api`, and `app` + `api` are detected and run
  together, each with its own command and working directory. You can also
  add custom services manually.
- **One-click cloudflared install** — if cloudflared isn't on your PC,
  Archbeam downloads and installs it on first run, and can update it from
  inside the app. No manual setup.
- **Quick tunnels, no account** — public `trycloudflare.com` URLs via
  cloudflared, with copy/open actions and live status. Quick tunnels for
  any localhost port, no project setup needed.
- **Password-protected links** — put a password in front of a public link;
  visitors log in before they reach your app, and repeated wrong guesses
  lock the login with an escalating timer.
- **Sensitive files blocked** — `.env`, `.git`/`.svn` internals and private
  keys are never served through a tunnel (per-project toggle, on by
  default, changeable live). Normal site requests are unaffected.
- **Local-only state** — a running project shows its localhost link first;
  the public link appears only when you create one, so project and tunnel
  state are never confused. With 2+ tunnels live, **Stop all tunnels**
  closes every public link at once.
- **Verified downloads** — cloudflared and Archbeam updates are SHA-256
  checked against the official GitHub release checksums before running.
- **Your own domain** — named tunnels let you share on a hostname you own
  after logging in to Cloudflare.
- **QR code share** — every live link gets a QR code for opening it on your
  phone.
- **Smarter running-ports list** — lists dev servers listening on your
  machine while hiding installed apps and MCP servers, so you can tunnel
  what's already running without wading through noise.
- **Live logs** — combined, timestamped output from your services and
  `cloudflared` inside the app.
- **Persistent projects** — your project list and configuration are saved
  locally and restored on launch.
- **Tray + close warning** — Archbeam warns before closing while tunnels
  are live, and can sit in the system tray.
- **Clean shutdown** — stopping a project or quitting Archbeam terminates
  the tunnel and child processes.

## Supported stacks (auto-detected)

| Stack | Detected from | Default port |
| --- | --- | --- |
| Next.js | `next` dependency | 3000 |
| Astro | `astro` dependency | 4321 |
| Vite / Vite + React / Vue / SvelteKit | `vite` dependency | 5173 |
| Remix | `@remix-run/react` dependency | 3000 |
| Nuxt | `nuxt` dependency | 3000 |
| Docusaurus | `@docusaurus/core` dependency | 3000 |
| Express | `express` dependency | 3000 |
| Create React App | `react-scripts` dependency | 3000 |
| Django | `manage.py` | 8000 |
| FastAPI | `FastAPI` / `uvicorn` in entry file | 8000 |
| Flask | `Flask` in entry file | 5000 |
| Python | `app.py` / `main.py` / `server.py` / `run.py`, `requirements.txt`, `pyproject.toml` | 8000 |
| Static HTML | `index.html` | 3000 |

Anything else still works — just set the start command and port yourself in
the project configuration. You can also pick a script file directly
(`.py`, `.js`, `.ts`, `.ps1`) and Archbeam will suggest the right command.

## How it works

Archbeam is an [Electron](https://www.electronjs.org/) app that drives the
official `cloudflared` program on your machine:

- The **main process** manages your saved projects, spawns your project's
  start commands, launches `cloudflared tunnel --url
  http://localhost:<port>` for quick tunnels, watches its output for the
  public `trycloudflare.com` URL, scans listening ports, and cleans up
  processes on exit.
- **Project detection** inspects a folder's `package.json`, lockfiles, and
  entry files to infer the stack, package manager, start command, and port.
- The **renderer** is the UI, talking to the main process through a small,
  context-isolated preload bridge.
- **Guard proxy** — a small local reverse proxy always sits between
  cloudflared and your app. It blocks sensitive paths (`.env*`, `.git/*`,
  `.svn/*`, private keys — including percent-encoded variants) with a
  plain 404, counts requests, and — when password protection is on —
  serves a login page so only requests with a valid login cookie (or HTTP
  Basic auth) reach your app, including WebSocket connections, so
  hot-reload and live features keep working. Wrong password guesses are
  rate-limited with an escalating lockout. The password never leaves your
  machine except when a visitor types it into the login page through the
  tunnel.
- **Verified binaries** — when Archbeam downloads cloudflared or an update
  of itself, it checks the file's SHA-256 against the checksum published
  with the official GitHub release (asset digest / `SHA256SUMS.txt`) and
  refuses to run anything that doesn't match.
- **Named tunnels** store no Cloudflare credentials in Archbeam. Logging in
  authorizes `cloudflared` itself, which manages its own `cert.pem`;
  Archbeam just asks cloudflared to create the tunnel and route the DNS.

Quick tunnels are Cloudflare's free, account-less tunnels: the URL is
random, temporary, and stops working when you stop the tunnel or close
Archbeam. Only share tunnel links with people you trust — anyone with the
link can reach your local app while the tunnel is up (turn on password
protection if that's a concern).

## Development

```bash
git clone https://github.com/buildwithvineet/archbeam.git
cd archbeam
npm install
npm start        # run the app in development
npm test         # run the test suite
npm run build    # build the Windows executable into dist/
```

`npm run build` first generates the app icon
(`scripts/generate-icon.js` — multi-size `build/icon.ico` plus the in-app
PNG, no binary assets in the repo), then uses
[electron-builder](https://www.electron.build/) to produce the portable
`Archbeam.exe` (and the unpacked app under `dist/win-unpacked/`) in
`dist/`, with the Archbeam icon and product metadata embedded in the
executable. The installer
(`Archbeam-Setup-<version>.exe`) is a custom WinForms app in
[`installer/`](installer/) with the unpacked app embedded as a payload;
`installer/build.ps1` compiles it with the inbox .NET Framework C#
compiler, so it needs no SDK.

### Releasing

Releases are built by GitHub Actions
([`.github/workflows/release.yml`](.github/workflows/release.yml)) on a
Windows runner. To cut a release:

1. Bump `version` in `package.json` and update
   [`.github/release-notes.md`](.github/release-notes.md).
2. Tag the commit `v<version>` (matching `package.json`) and push the tag —
   or run the **Release** workflow manually from the Actions tab.
3. The workflow verifies the tag matches `package.json`, builds
   `Archbeam.exe`, builds `Archbeam-Setup-<version>.exe`, packages
   `Archbeam-<version>-portable.zip`, generates
   `SHA256SUMS.txt`, and publishes (or updates) the GitHub Release with
   those assets.

## License

[MIT](LICENSE) © Vineet Singh

Archbeam is not affiliated with Cloudflare. Cloudflare and cloudflared are
trademarks of Cloudflare, Inc.
