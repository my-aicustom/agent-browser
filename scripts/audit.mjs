import { mkdirSync } from 'fs';
import { spawnSync } from 'child_process';
import { dirname, isAbsolute, join, resolve } from 'path';
import { buildBosEnv, ensureRuntimeDirs, MOBILE_USER_AGENT } from './bos-env.mjs';

const DEFAULT_WCAG_TAGS = 'wcag2a,wcag2aa,wcag21a,wcag21aa';

const GEOMETRY_LINTER_SCRIPT = `(() => {
  const issues = [];

  function getPath(el) {
    if (!el || !el.tagName) return 'unknown';
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.className && typeof el.className === 'string') {
      const cls = el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
      if (cls) s += '.' + cls;
    }
    return s;
  }

  function isVisible(el) {
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  // A. Audit Text Wrap & Awkward Multiline pada Elemen Pendek/Badge
  const metaSelectors = '.badge, .pill, [class*="badge"], [class*="pill"], .user-nip, .mono, small, .cap, .btn, .tag, [class*="tag"]';
  const metaElements = document.querySelectorAll(metaSelectors);
  metaElements.forEach((el) => {
    if (!isVisible(el) || el.children.length > 1) return;
    const text = (el.innerText || '').trim();
    if (!text || text.length <= 3) return;

    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((r) => r.width > 2 && r.height > 2);
      if (rects.length <= 1) return;

      const style = window.getComputedStyle(el);
      const fontSize = parseFloat(style.fontSize) || 12;
      const wrapThreshold = Math.max(10, fontSize * 0.8);

      const uniqueLines = [];
      rects.forEach((r) => {
        if (!uniqueLines.some((top) => Math.abs(top - r.top) < wrapThreshold)) {
          uniqueLines.push(r.top);
        }
      });

      if (uniqueLines.length > 1 && text.length < 40) {
        issues.push({
          severity: 'CRITICAL',
          type: 'AWKWARD_TEXT_WRAP',
          selector: getPath(el),
          text: text.slice(0, 40),
          detail: 'Teks pendek (' + text.length + ' karakter) patah menjadi ' + uniqueLines.length + ' baris vertikal.',
          fix: 'Gunakan white-space: nowrap, perlebar container, atau kurangi padding horizontal.',
        });
      }
    } catch {}
  });

  // B. Audit Tabrakan Geometri (Bounding Box Overlap Collision)
  const interactiveElements = Array.from(
    document.querySelectorAll('.btn, button, input, select, .user-profile-card, .user-role-badge, .nav-item, .card, .count')
  );
  const boxes = interactiveElements
    .filter(isVisible)
    .map((el) => ({ el, rect: el.getBoundingClientRect(), sel: getPath(el) }))
    .filter((b) => b.rect.width > 2 && b.rect.height > 2);

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;

      const overlap = !(
        a.rect.right <= b.rect.left + 2 ||
        a.rect.left >= b.rect.right - 2 ||
        a.rect.bottom <= b.rect.top + 2 ||
        a.rect.top >= b.rect.bottom - 2
      );

      if (overlap) {
        issues.push({
          severity: 'CRITICAL',
          type: 'BOUNDING_BOX_COLLISION',
          selector: a.sel + ' vs ' + b.sel,
          detail:
            'Dua elemen bertabrakan di viewport: (' +
            Math.round(a.rect.left) + ', ' + Math.round(a.rect.top) + ') vs (' +
            Math.round(b.rect.left) + ', ' + Math.round(b.rect.top) + ').',
          fix: 'Periksa z-index, margin, display: flex gap, atau floating styles.',
        });
      }
    }
  }

  // C. Audit Horizontal Overflow / Container Bleed
  const allContainers = document.querySelectorAll('*');
  allContainers.forEach((el) => {
    if (!isVisible(el)) return;
    if (el.scrollWidth > el.clientWidth + 3) {
      const style = window.getComputedStyle(el);
      if (style.overflowX === 'visible' && el.clientWidth > 30) {
        issues.push({
          severity: 'WARNING',
          type: 'HORIZONTAL_OVERFLOW',
          selector: getPath(el),
          detail: 'Konten bocor horizontal: scrollWidth (' + el.scrollWidth + 'px) > clientWidth (' + el.clientWidth + 'px).',
          fix: 'Pasang overflow: hidden / auto, atau sesuaikan min-width child elemen.',
        });
      }
    }
  });

  // D. Audit Teks Sempit Tergencet (Squished Typography)
  const textNodes = document.querySelectorAll('p, span, b, a, div');
  textNodes.forEach((el) => {
    if (!isVisible(el) || el.children.length > 0) return;
    const text = (el.innerText || '').trim();
    if (text.length > 15) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.width < 50 && rect.height > 40) {
        issues.push({
          severity: 'WARNING',
          type: 'SQUISHED_TEXT',
          selector: getPath(el),
          text: text.slice(0, 30),
          detail: 'Teks panjang tergencet horizontal dalam kolom sempit (' + Math.round(rect.width) + 'px).',
          fix: 'Beri flex-grow, min-width, atau ubah struktur layout flex/grid.',
        });
      }
    }
  });

  return issues;
})()`;

function printAuditHelp() {
  console.log(`agent-browser audit - Visual, DOM geometry, WCAG accessibility, console & network audit

Usage:
  agent-browser audit <url> [shotPath] [options]
  agent-browser audit --session <name> --current [options]

Options:
  --out <path>         Screenshot output path (suffixes _desktop/_mobile added)
  --json               Output full structured JSON report
  --desktop-only       Audit Desktop (1440x900) viewport only
  --mobile-only        Audit Mobile (390x844) viewport only
  --wait-ms <ms>       Extra settle wait after load (default: 1000)
  --tags <tags>        Axe-core WCAG tags (default: ${DEFAULT_WCAG_TAGS})
  --session <name>     Session name (required with --current)
  --current            Audit already-open session page without navigating
  -h, --help           Show this help message
`);
}

function parseAuditArgs(rawArgs) {
  const opts = {
    url: null,
    out: null,
    json: false,
    desktopOnly: false,
    mobileOnly: false,
    waitMs: 1000,
    tags: DEFAULT_WCAG_TAGS,
    session: null,
    current: false,
    help: false,
  };
  const positionals = [];

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--desktop-only') {
      opts.desktopOnly = true;
    } else if (arg === '--mobile-only') {
      opts.mobileOnly = true;
    } else if (arg === '--current') {
      opts.current = true;
    } else if (arg === '--out' && rawArgs[i + 1]) {
      opts.out = rawArgs[++i];
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice(6);
    } else if (arg === '--session' && rawArgs[i + 1]) {
      opts.session = rawArgs[++i];
    } else if (arg.startsWith('--session=')) {
      opts.session = arg.slice(10);
    } else if (arg === '--wait-ms' && rawArgs[i + 1]) {
      const parsed = Number.parseInt(rawArgs[++i], 10);
      if (Number.isFinite(parsed) && parsed >= 0) opts.waitMs = parsed;
    } else if (arg.startsWith('--wait-ms=')) {
      const parsed = Number.parseInt(arg.slice(10), 10);
      if (Number.isFinite(parsed) && parsed >= 0) opts.waitMs = parsed;
    } else if (arg === '--tags' && rawArgs[i + 1]) {
      opts.tags = rawArgs[++i];
    } else if (arg.startsWith('--tags=')) {
      opts.tags = arg.slice(7);
    } else if (!arg.startsWith('-')) {
      positionals.push(arg);
    } else {
      throw new Error(`Unknown audit option: ${arg}`);
    }
  }

  if (positionals[0]) opts.url = positionals[0];
  if (positionals[1] && !opts.out) opts.out = positionals[1];

  return opts;
}

function resolveShotPath(outArg, auditsDir, suffix, singleShotExact = false) {
  if (!outArg) {
    return join(auditsDir, `last_audit_${suffix}.png`);
  }
  const abs = isAbsolute(outArg) ? outArg : resolve(process.cwd(), outArg);
  if (singleShotExact && /\.png$/i.test(abs)) {
    return abs;
  }
  if (/\.png$/i.test(abs)) {
    return abs.replace(/\.png$/i, `_${suffix}.png`);
  }
  return `${abs}_${suffix}.png`;
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const lastLine = trimmed.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{'));
    if (!lastLine) return null;
    try {
      return JSON.parse(lastLine);
    } catch {
      return null;
    }
  }
}

function runNative(binaryPath, env, session, cmdArgs, { stdin = null, timeout = 30000, json = true } = {}) {
  const fullArgs = [];
  if (session) fullArgs.push('--session', session);
  fullArgs.push(...cmdArgs);
  if (json && !cmdArgs.includes('--json')) fullArgs.push('--json');

  const res = spawnSync(binaryPath, fullArgs, {
    env,
    input: stdin ?? undefined,
    encoding: 'utf8',
    timeout,
    maxBuffer: 25 * 1024 * 1024,
    windowsHide: true,
  });

  const parsed = json ? parseJsonSafe(res.stdout) : null;
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error ? res.error.message : null,
    parsed,
    ok: res.status === 0 && (parsed ? parsed.success !== false : true),
    data: parsed?.data ?? null,
    errMsg: parsed?.error || (res.stderr || '').trim() || (res.error ? res.error.message : ''),
  };
}

function formatNetworkFailure(req) {
  const method = req.method || 'GET';
  const url = req.url || '(unknown)';
  if (typeof req.status === 'number' && req.status >= 400) {
    return `[${req.status}] ${method} ${url}`;
  }
  const reason = req.failureText || req.errorText || req.error || 'failed';
  return `[ERR:${reason}] ${method} ${url}`;
}

function auditSingleSession({ binaryPath, baseEnv, dirs, session, viewport, url, shotPath, waitMs, tags, isCurrent }) {
  const env = viewport.userAgent
    ? { ...baseEnv, AGENT_BROWSER_USER_AGENT: viewport.userAgent }
    : baseEnv;

  const result = {
    viewport: viewport.name,
    url: url || '(current session)',
    screenshot: shotPath,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    geometryDefects: [],
    a11yViolations: [],
    auditErrors: [],
  };

  try {
    if (!isCurrent) {
      const vpRes = runNative(binaryPath, env, session, ['set', 'viewport', String(viewport.width), String(viewport.height)], {
        timeout: 25000,
      });
      if (!vpRes.ok) {
        result.auditErrors.push(`set viewport gagal: ${vpRes.errMsg || 'exit ' + vpRes.status}`);
      }

      const openRes = runNative(binaryPath, env, session, ['open', url], { timeout: 35000 });
      if (!openRes.ok) {
        result.auditErrors.push(`open ${url} gagal: ${openRes.errMsg || 'exit ' + openRes.status}`);
        return result;
      }

      // Try networkidle with bounded timeout; proceed cleanly on streaming/polling pages.
      runNative(
        binaryPath,
        { ...env, AGENT_BROWSER_DEFAULT_TIMEOUT: '5000' },
        session,
        ['wait', '--load', 'networkidle'],
        { timeout: 8000 }
      );
    }

    if (waitMs > 0) {
      runNative(binaryPath, env, session, ['wait', String(waitMs)], { timeout: waitMs + 5000 });
    }

    // 1. Full-page screenshot
    const shotRes = runNative(binaryPath, env, session, ['screenshot', '--full', shotPath], { timeout: 25000 });
    if (!shotRes.ok) {
      result.auditErrors.push(`screenshot gagal: ${shotRes.errMsg || 'exit ' + shotRes.status}`);
    }

    // 2. 4-layer DOM Geometry Linter via stdin
    const evalRes = runNative(binaryPath, env, session, ['eval', '--stdin'], {
      stdin: GEOMETRY_LINTER_SCRIPT,
      timeout: 25000,
    });
    if (evalRes.ok && evalRes.data) {
      let rawVal = evalRes.data.result;
      if (typeof rawVal === 'string') {
        try {
          rawVal = JSON.parse(rawVal);
        } catch {
          rawVal = [];
        }
      }
      if (Array.isArray(rawVal)) result.geometryDefects = rawVal;
      if (evalRes.data.origin) result.url = evalRes.data.origin;
    } else if (!evalRes.ok) {
      result.auditErrors.push(`geometry eval gagal: ${evalRes.errMsg || 'exit ' + evalRes.status}`);
    }

    // 3. Built-in Deque Axe-Core WCAG Audit
    const a11yArgs = ['a11y'];
    if (tags) a11yArgs.push('--tags', tags);
    const a11yRes = runNative(binaryPath, env, session, a11yArgs, { timeout: 30000 });
    if (a11yRes.ok && a11yRes.data && Array.isArray(a11yRes.data.violations)) {
      if (a11yRes.data.url) result.url = a11yRes.data.url;
      result.a11yViolations = a11yRes.data.violations.map((v) => ({
        id: v.id,
        impact: String(v.impact || 'minor').toUpperCase(),
        help: v.help,
        helpUrl: v.helpUrl,
        nodes: Array.isArray(v.nodes)
          ? v.nodes.slice(0, 3).map((n) => ({
              target: Array.isArray(n.target) ? n.target.join(' ') : String(n.target || ''),
              html: String(n.html || '').slice(0, 120),
              failureSummary: n.failureSummary || '',
            }))
          : [],
      }));
    } else if (!a11yRes.ok) {
      result.auditErrors.push(`a11y gagal: ${a11yRes.errMsg || 'exit ' + a11yRes.status}`);
    }

    // 4. Console errors
    const consoleRes = runNative(binaryPath, env, session, ['console'], { timeout: 15000 });
    if (consoleRes.ok && consoleRes.data && Array.isArray(consoleRes.data.messages)) {
      result.consoleErrors = consoleRes.data.messages
        .filter((m) => String(m.type || m.level || '').toLowerCase() === 'error')
        .map((m) => m.text || JSON.stringify(m));
    }

    // 5. Uncaught page errors
    const errRes = runNative(binaryPath, env, session, ['errors'], { timeout: 15000 });
    if (errRes.ok && errRes.data && Array.isArray(errRes.data.errors)) {
      result.pageErrors = errRes.data.errors.map((e) => {
        if (typeof e === 'string') return e;
        const loc = e.url ? ` (${e.url}${e.line != null ? `:${e.line}` : ''})` : '';
        return `${e.text || e.message || JSON.stringify(e)}${loc}`;
      });
    }

    // 6. Network 4xx/5xx & failures
    const netRes = runNative(binaryPath, env, session, ['network', 'requests'], { timeout: 15000 });
    if (netRes.ok && netRes.data && Array.isArray(netRes.data.requests)) {
      result.failedRequests = netRes.data.requests
        .filter((r) => (typeof r.status === 'number' && r.status >= 400) || r.failed === true || (r.error && !r.status))
        .map(formatNetworkFailure);
    }
  } finally {
    if (!isCurrent) {
      runNative(binaryPath, env, session, ['close'], { timeout: 10000 });
    }
  }

  return result;
}

function countFatalIssues(res) {
  const seriousA11y = res.a11yViolations.filter(
    (v) => v.impact === 'CRITICAL' || v.impact === 'SERIOUS'
  ).length;
  return (
    res.auditErrors.length +
    res.geometryDefects.length +
    res.consoleErrors.length +
    res.pageErrors.length +
    res.failedRequests.length +
    seriousA11y
  );
}

function printTextReport(results, totalFatal) {
  console.log('\n==============================================================================');
  console.log(`AGENT-BROWSER AUDIT REPORT (Fatal/Serious Issues: ${totalFatal})`);
  console.log('==============================================================================');

  for (const res of results) {
    console.log(`\nViewport: ${res.viewport}`);
    console.log(`  URL       : ${res.url}`);
    console.log(`  Screenshot: ${res.screenshot}`);

    if (res.auditErrors.length > 0) {
      console.log(`  Audit Execution Errors (${res.auditErrors.length}):`);
      res.auditErrors.forEach((e) => console.log(`    - ${e}`));
    }

    if (res.consoleErrors.length > 0) {
      console.log(`  Console Errors (${res.consoleErrors.length}):`);
      res.consoleErrors.forEach((e) => console.log(`    - ${e}`));
    }

    if (res.pageErrors.length > 0) {
      console.log(`  Uncaught Page Errors (${res.pageErrors.length}):`);
      res.pageErrors.forEach((e) => console.log(`    - ${e}`));
    }

    if (res.failedRequests.length > 0) {
      console.log(`  Failed Network Requests (${res.failedRequests.length}):`);
      res.failedRequests.forEach((r) => console.log(`    - ${r}`));
    }

    if (res.geometryDefects.length === 0) {
      console.log('  Geometry DOM: CLEAN (0 collisions / wraps / overflows / squished text)');
    } else {
      console.log(`  Geometry DOM Defects (${res.geometryDefects.length}):`);
      res.geometryDefects.forEach((d, idx) => {
        console.log(`    ${idx + 1}. [${d.severity}] ${d.type} -> ${d.selector}`);
        console.log(`       Detail: ${d.detail}`);
        if (d.text) console.log(`       Text  : "${d.text}"`);
        console.log(`       Fix   : ${d.fix}`);
      });
    }

    if (res.a11yViolations.length === 0) {
      console.log('  WCAG Accessibility (axe-core 4.12.1): CLEAN (0 violations)');
    } else {
      console.log(`  WCAG Accessibility Violations (${res.a11yViolations.length}):`);
      res.a11yViolations.forEach((v, idx) => {
        console.log(`    ${idx + 1}. [${v.impact}] ${v.id}: ${v.help}`);
        v.nodes.forEach((n) => {
          console.log(`       Target : ${n.target}`);
          console.log(`       Snippet: ${n.html}`);
        });
      });
    }
  }

  console.log('\n==============================================================================');
  if (totalFatal === 0) {
    console.log('AUDIT PASSED: Clean layout, zero console/network errors, WCAG compliant.');
  } else {
    console.log('AUDIT FAILED: Issues found above.');
  }
}

export async function runAudit(binaryPath, packageRoot, rawArgs) {
  let opts;
  try {
    opts = parseAuditArgs(rawArgs);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    return 1;
  }

  if (opts.help) {
    printAuditHelp();
    return 0;
  }

  if (opts.current) {
    if (!opts.session) {
      console.error('Error: --current requires --session <name>.');
      return 1;
    }
  } else if (!opts.url) {
    printAuditHelp();
    return 1;
  }

  const dirs = ensureRuntimeDirs(packageRoot);
  const baseEnv = buildBosEnv(packageRoot, process.env, rawArgs);
  const runId = `${process.pid}-${Date.now()}`;
  const results = [];

  if (opts.current) {
    const shotPath = resolveShotPath(opts.out, dirs.audits, 'current', true);
    mkdirSync(dirname(shotPath), { recursive: true });
    results.push(
      auditSingleSession({
        binaryPath,
        baseEnv,
        dirs,
        session: opts.session,
        viewport: { name: `Session (${opts.session})` },
        url: null,
        shotPath,
        waitMs: 0,
        tags: opts.tags,
        isCurrent: true,
      })
    );
  } else {
    const viewports = [];
    if (!opts.mobileOnly) {
      viewports.push({ key: 'desktop', name: 'Desktop (1440x900)', width: 1440, height: 900, userAgent: null });
    }
    if (!opts.desktopOnly) {
      viewports.push({
        key: 'mobile',
        name: 'Mobile (390x844)',
        width: 390,
        height: 844,
        userAgent: MOBILE_USER_AGENT,
      });
    }

    for (const vp of viewports) {
      const shotPath = resolveShotPath(opts.out, dirs.audits, vp.key, false);
      mkdirSync(dirname(shotPath), { recursive: true });
      const session = `audit-${vp.key}-${runId}`;
      results.push(
        auditSingleSession({
          binaryPath,
          baseEnv,
          dirs,
          session,
          viewport: vp,
          url: opts.url,
          shotPath,
          waitMs: opts.waitMs,
          tags: opts.tags,
          isCurrent: false,
        })
      );
    }
  }

  const totalFatalIssues = results.reduce((sum, r) => sum + countFatalIssues(r), 0);

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: totalFatalIssues === 0,
          totalFatalIssues,
          results,
        },
        null,
        2
      )
    );
  } else {
    printTextReport(results, totalFatalIssues);
  }

  return totalFatalIssues === 0 ? 0 : 1;
}
