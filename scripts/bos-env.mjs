import { existsSync, mkdirSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { arch, platform } from 'os';

const PLAYWRIGHT_BROWSERS_DIR = 'D:\\code\\.system_tools\\playwright-browsers';
const MOBILE_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function isUsableFile(filePath) {
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

export function getRuntimeDirs(packageRoot) {
  const root = join(packageRoot, '.runtime');
  return {
    root,
    audits: join(root, 'audits'),
    downloads: join(root, 'downloads'),
    sockets: join(root, 'sockets'),
    flows: join(root, 'flows'),
    tmp: join(root, 'tmp'),
    desktop: join(root, 'desktop'),
  };
}

export function ensureRuntimeDirs(packageRoot) {
  const dirs = getRuntimeDirs(packageRoot);
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
  }
  return dirs;
}

export function findChromiumBinary(searchRoot = PLAYWRIGHT_BROWSERS_DIR) {
  if (!existsSync(searchRoot)) return null;
  let entries = [];
  try {
    entries = readdirSync(searchRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('chromium'))
      .map((d) => d.name)
      .sort()
      .reverse();
  } catch {
    return null;
  }

  for (const name of entries) {
    const dir = join(searchRoot, name);
    const candidates =
      platform() === 'win32'
        ? [join(dir, 'chrome-win64', 'chrome.exe'), join(dir, 'chrome-win', 'chrome.exe'), join(dir, 'chrome.exe')]
        : platform() === 'darwin'
          ? [join(dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium')]
          : [join(dir, 'chrome-linux', 'chrome'), join(dir, 'chrome-linux64', 'chrome')];

    for (const candidate of candidates) {
      if (isUsableFile(candidate)) return candidate;
    }
  }
  return null;
}

function hasExplicitFlag(argv, flagName) {
  return argv.some((arg) => arg === flagName || arg.startsWith(`${flagName}=`));
}

function pointsToDiskC(p) {
  return typeof p === 'string' && /^[cC]:[\\/]/.test(p.trim());
}

/**
 * Builds an environment anchored to Disk D (.runtime/ + D:\code\.system_tools\playwright-browsers)
 * so Chromium profiles, sockets, downloads, screenshots, and desktop state never bloat Disk C.
 */
export function buildBosEnv(packageRoot, baseEnv = process.env, argv = []) {
  const dirs = ensureRuntimeDirs(packageRoot);
  const env = { ...baseEnv };

  if (!env.AGENT_BROWSER_EXECUTABLE_PATH && !hasExplicitFlag(argv, '--executable-path')) {
    const chromium = findChromiumBinary();
    if (chromium) env.AGENT_BROWSER_EXECUTABLE_PATH = chromium;
  }

  if (!env.AGENT_BROWSER_SOCKET_DIR) env.AGENT_BROWSER_SOCKET_DIR = dirs.sockets;
  if (!env.AGENT_BROWSER_DOWNLOAD_PATH) env.AGENT_BROWSER_DOWNLOAD_PATH = dirs.downloads;
  if (!env.AGENT_BROWSER_SCREENSHOT_DIR) env.AGENT_BROWSER_SCREENSHOT_DIR = dirs.audits;
  if (!env.AGENT_BROWSER_FLOWS_DIR) env.AGENT_BROWSER_FLOWS_DIR = dirs.flows;
  if (!env.AGENT_DESKTOP_HOME) env.AGENT_DESKTOP_HOME = dirs.desktop;

  // Keep Rust std::env::temp_dir() off C:\Users\...\AppData\Local\Temp when running on Windows.
  if (!env.TMP || pointsToDiskC(env.TMP)) env.TMP = dirs.tmp;
  if (!env.TEMP || pointsToDiskC(env.TEMP)) env.TEMP = dirs.tmp;

  return env;
}

export function findDesktopBinary(packageRoot) {
  const binDir = join(packageRoot, 'vendor', 'node_modules', 'agent-desktop', 'bin');
  const os = platform();
  const cpu = arch();
  let candidates = [];

  if (os === 'win32') {
    candidates =
      cpu === 'arm64'
        ? ['agent-desktop-win32-arm64.exe', 'agent-desktop-win32-x64.exe', 'agent-desktop.exe']
        : ['agent-desktop-win32-x64.exe', 'agent-desktop.exe'];
  } else if (os === 'darwin') {
    candidates = [`agent-desktop-darwin-${cpu === 'arm64' ? 'arm64' : 'x64'}`, 'agent-desktop'];
  } else {
    candidates = [`agent-desktop-linux-${cpu === 'arm64' ? 'arm64' : 'x64'}`, 'agent-desktop'];
  }

  for (const name of candidates) {
    const full = join(binDir, name);
    if (isUsableFile(full)) return full;
  }
  return null;
}

export { MOBILE_USER_AGENT };
