# Portway

**Run local projects and share them instantly with Cloudflare quick tunnels.**

🌐 Website: https://buildwithvineet.github.io/portway/

![Portway running a project with an active Cloudflare tunnel](docs/assets/screenshot-main.png)

Portway is a Windows desktop app that takes the friction out of demoing work
in progress. Point it at a project folder and it detects your stack, start
command, and port automatically. Hit **Run**, then **Create Cloudflare
tunnel**, and you get a public `https://….trycloudflare.com` link you can
send to anyone — no deployment, no port forwarding, no Cloudflare account
needed.

Already have something running? Portway can also tunnel any localhost port
directly, and it can scan your machine for active listening ports so you can
share a running app in one click.

## Download

Grab the latest build from the
[**Releases**](https://github.com/buildwithvineet/portway/releases) page:

| File | What it is |
| --- | --- |
| `Portway.exe` | Single-file portable build — just download and run, no installation |
| `Portway-1.0.0-portable.zip` | Portable ZIP — extract anywhere and run `Portway.exe` inside |

> **Note:** Portway is not code-signed yet, so Windows SmartScreen may warn
> you the first time you run it. Choose **More info → Run anyway**.

## Requirements

- **Windows 10/11 (64-bit)**
- **[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)**
  installed and available on your system. Portway looks for it in the
  standard install locations and on your `PATH`. The easiest way to install
  it:

  ```powershell
  winget install --id Cloudflare.cloudflared
  ```

- Whatever runtime your own project needs (Node.js, Python, etc.) — Portway
  runs your project's normal start command.

## Quick start

1. Open Portway and click **Open a local project folder**.
2. Portway inspects the folder and pre-fills the stack, port, and start
   command. Adjust anything if needed, then **Save & run**.
3. Watch your project's output in the built-in log viewer.
4. Click **Create Cloudflare tunnel**. Portway starts your project if it
   isn't running, launches `cloudflared`, and shows your public
   `trycloudflare.com` URL with a copy button.
5. Share the link. Click **Stop** when you're done — Portway terminates the
   tunnel and your project processes cleanly.

### Just need a tunnel for something already running?

- Type a port (`3000`) or a localhost URL (`http://localhost:5173`) into the
  quick-tunnel box and create a tunnel instantly.
- Or use the active-ports scan to see what's already listening on your
  machine and tunnel it in one click.

## Features

- **Automatic project detection** — stack, package manager (npm / yarn /
  pnpm / bun), start command, and default port are inferred from your folder.
- **Multi-service projects** — monorepo layouts like `frontend` + `backend`,
  `client` + `server`, `web` + `api`, and `app` + `api` are detected and run
  together, each with its own command and working directory. You can also
  add custom services manually.
- **One-click Cloudflare quick tunnels** — public `trycloudflare.com` URLs
  via your installed `cloudflared`, with copy/open actions and live status.
- **Quick tunnels for any port** — tunnel a bare port or localhost URL
  without adding a project first.
- **Active port scanner** — lists processes listening on your machine so you
  can tunnel what's already running.
- **Live logs** — combined, timestamped output from your services and
  `cloudflared` inside the app.
- **Persistent projects** — your project list and configuration are saved
  locally and restored on launch.
- **Clean shutdown** — stopping a project or quitting Portway terminates the
  tunnel and child processes.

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
(`.py`, `.js`, `.ts`, `.ps1`) and Portway will suggest the right command.

## How it works

Portway is an [Electron](https://www.electronjs.org/) app:

- The **main process** (`src/main.js`) manages your saved projects, spawns
  your project's start commands, launches `cloudflared tunnel --url
  http://localhost:<port>`, watches its output for the public
  `trycloudflare.com` URL, scans listening ports, and cleans up processes on
  exit.
- **Project detection** (`src/projectDetector.js`) inspects a folder's
  `package.json`, lockfiles, and entry files to infer the stack, package
  manager, start command, and port.
- The **renderer** (`src/renderer/`) is the UI, talking to the main process
  through a small, context-isolated preload bridge (`src/preload.js`).

Quick tunnels are Cloudflare's free, account-less tunnels: the URL is
random, temporary, and stops working when you stop the tunnel or close
Portway. Only share tunnel links with people you trust — anyone with the
link can reach your local app while the tunnel is up.

## Run from source

```bash
git clone https://github.com/buildwithvineet/portway.git
cd portway
npm install
npm start
```

## Build the Windows executable

```bash
npm run build
```

This uses [electron-builder](https://www.electron.build/) to produce the
portable `Portway.exe` in `dist/`.

## Project structure

```text
portway/
├── package.json            # App metadata + electron-builder config
├── package-lock.json
└── src/
    ├── main.js             # Electron main process: projects, tunnels, ports
    ├── preload.js          # Context-isolated IPC bridge
    ├── projectDetector.js  # Stack / command / port auto-detection
    └── renderer/
        ├── index.html      # UI layout and styles
        └── app.js          # UI logic
```

## License

[ISC](LICENSE) © Vineet Singh
