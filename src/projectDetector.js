const fs = require('fs');
const path = require('path');

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function detectPackageManager(folderPath) {
  if (fileExists(path.join(folderPath, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fileExists(path.join(folderPath, 'yarn.lock'))) return 'yarn';
  if (fileExists(path.join(folderPath, 'bun.lockb')) || fileExists(path.join(folderPath, 'bun.lock'))) return 'bun';
  return 'npm';
}

function detectNodeProject(folderPath) {
  const pkgPath = path.join(folderPath, 'package.json');
  const pkg = readJsonSafe(pkgPath);
  if (!pkg) return null;

  const pm = detectPackageManager(folderPath);
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const scripts = pkg.scripts || {};

  let stack = 'Node.js';
  let port = 3000;

  if (deps.next) {
    stack = 'Next.js';
    port = 3000;
  } else if (deps.astro) {
    stack = 'Astro';
    port = 4321;
  } else if (deps.vite) {
    stack = deps.react ? 'Vite + React' : deps.svelte ? 'SvelteKit / Vite' : deps.vue ? 'Vite + Vue' : 'Vite';
    port = 5173;
  } else if (deps['@remix-run/react']) {
    stack = 'Remix';
    port = 3000;
  } else if (deps.nuxt) {
    stack = 'Nuxt';
    port = 3000;
  } else if (deps['@docusaurus/core']) {
    stack = 'Docusaurus';
    port = 3000;
  } else if (deps.express) {
    stack = 'Express';
    port = 3000;
  } else if (deps['react-scripts']) {
    stack = 'Create React App';
    port = 3000;
  }

  let command = `${pm} run dev`;
  if (scripts.dev) {
    command = pm === 'yarn' ? 'yarn dev' : `${pm} run dev`;
  } else if (scripts.start) {
    command = `${pm} start`;
  } else if (scripts.serve) {
    command = pm === 'yarn' ? 'yarn serve' : `${pm} run serve`;
  } else if (pkg.main) {
    command = `node "${pkg.main}"`;
  }

  return { stack, port, command };
}

function detectPythonProject(folderPath) {
  if (fileExists(path.join(folderPath, 'manage.py'))) {
    return {
      stack: 'Django',
      port: 8000,
      command: 'python manage.py runserver'
    };
  }

  const pyEntries = ['app.py', 'main.py', 'server.py', 'run.py'];
  for (const entry of pyEntries) {
    if (fileExists(path.join(folderPath, entry))) {
      const content = (() => {
        try {
          return fs.readFileSync(path.join(folderPath, entry), 'utf8');
        } catch {
          return '';
        }
      })();
      if (content.includes('FastAPI') || content.includes('uvicorn')) {
        const mod = entry.replace(/\.py$/, '');
        return {
          stack: 'FastAPI',
          port: 8000,
          command: `uvicorn ${mod}:app --reload --port 8000`
        };
      }
      if (content.includes('Flask')) {
        return {
          stack: 'Flask',
          port: 5000,
          command: `python ${entry}`
        };
      }
      return {
        stack: 'Python',
        port: 8000,
        command: `python ${entry}`
      };
    }
  }

  if (fileExists(path.join(folderPath, 'requirements.txt')) || fileExists(path.join(folderPath, 'pyproject.toml'))) {
    return {
      stack: 'Python',
      port: 8000,
      command: 'python main.py'
    };
  }

  return null;
}

function detectSingleDir(dirPath) {
  const nodeInfo = detectNodeProject(dirPath);
  if (nodeInfo) return nodeInfo;

  const pyInfo = detectPythonProject(dirPath);
  if (pyInfo) return pyInfo;

  if (fileExists(path.join(dirPath, 'index.html'))) {
    return {
      stack: 'Static HTML',
      port: 3000,
      command: 'npx --yes serve -l 3000'
    };
  }

  return null;
}

function detectProjectConfig(folderPath) {
  const name = path.basename(folderPath) || 'local-project';

  // Check if root itself is a project
  const rootInfo = detectSingleDir(folderPath);
  if (rootInfo) {
    return {
      name,
      path: folderPath,
      stack: rootInfo.stack,
      port: rootInfo.port,
      services: [
        {
          id: 'svc-1',
          name: 'App',
          command: rootInfo.command,
          cwd: ''
        }
      ]
    };
  }

  // Check common multi-folder monorepo patterns (e.g. frontend + backend)
  const subPairs = [
    ['frontend', 'backend'],
    ['client', 'server'],
    ['web', 'api'],
    ['app', 'api']
  ];

  for (const [frontDir, backDir] of subPairs) {
    const frontPath = path.join(folderPath, frontDir);
    const backPath = path.join(folderPath, backDir);
    const frontInfo = fileExists(frontPath) ? detectSingleDir(frontPath) : null;
    const backInfo = fileExists(backPath) ? detectSingleDir(backPath) : null;

    if (frontInfo || backInfo) {
      const services = [];
      let primaryPort = 3000;
      const stacks = [];

      if (backInfo) {
        services.push({
          id: 'svc-back',
          name: backDir,
          command: backInfo.command,
          cwd: backDir
        });
        stacks.push(backInfo.stack);
        primaryPort = backInfo.port;
      }

      if (frontInfo) {
        services.push({
          id: 'svc-front',
          name: frontDir,
          command: frontInfo.command,
          cwd: frontDir
        });
        stacks.unshift(frontInfo.stack);
        primaryPort = frontInfo.port;
      }

      return {
        name,
        path: folderPath,
        stack: stacks.join(' + '),
        port: primaryPort,
        services
      };
    }
  }

  return {
    name,
    path: folderPath,
    stack: 'Local Project',
    port: 3000,
    services: [
      {
        id: 'svc-1',
        name: 'App',
        command: 'npm run dev',
        cwd: ''
      }
    ]
  };
}

module.exports = { detectProjectConfig };
