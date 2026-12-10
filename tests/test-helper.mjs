import fs from 'fs';
import path from 'path';
import http from 'http';
import vm from 'vm';
import { spawn, execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Extracts a specific JS module or block from index.html into a VM sandbox
 */
export function extractFromHtml(htmlRelativePath, regexPattern, exportKey, extraContext = {}) {
    const fullPath = path.join(ROOT_DIR, htmlRelativePath);
    const html = fs.readFileSync(fullPath, 'utf8');
    const match = html.match(regexPattern);
    if (!match) {
        throw new Error(`Pattern not found in ${htmlRelativePath}: ${regexPattern}`);
    }
    const context = {
        console,
        Date,
        Math,
        Array,
        String,
        RegExp,
        JSON,
        Set,
        WeakMap,
        ...extraContext
    };
    vm.createContext(context);
    vm.runInContext(match[0] + (exportKey ? `; this.${exportKey} = ${exportKey};` : ''), context);
    return exportKey ? context[exportKey] : context;
}

/**
 * Starts a minimal zero-dependency static HTTP server
 */
export function createStaticServer(port = 8190) {
    const server = http.createServer((req, res) => {
        let reqPath = req.url.split('?')[0];
        if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
        const filePath = path.join(ROOT_DIR, reqPath);
        if (!fs.existsSync(filePath)) {
            res.writeHead(404);
            res.end('Not Found');
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const mimeTypes = {
            '.html': 'text/html; charset=utf-8',
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.json': 'application/json',
            '.png': 'image/png',
            '.svg': 'image/svg+xml'
        };
        res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
    });

    return new Promise((resolve) => {
        // 測試在 launchHeadlessChrome 失敗時不會走到 server.close()（它在 try 之外），
        // unref 讓還開著的 server 不會撐住行程，否則整個 node --test 會一直等下去
        server.unref();
        server.listen(port, '127.0.0.1', () => {
            resolve({
                server,
                url: `http://127.0.0.1:${port}`,
                close: () => new Promise(cb => {
                    // Chrome 被強制結束後可能留下 keep-alive 連線，server.close() 會一直等它們
                    server.closeAllConnections?.();
                    server.close(() => cb());
                })
            });
        });
    });
}

/**
 * Resolves Chrome / Chromium executable path across macOS, Linux, and Windows.
 * Supports CHROME_PATH, PUPPETEER_EXECUTABLE_PATH, and GOOGLE_CHROME_BIN env vars.
 */
export function findChromeExecutable() {
    // 1. Check environment variables
    const envCandidate = process.env.CHROME_PATH ||
                         process.env.PUPPETEER_EXECUTABLE_PATH ||
                         process.env.GOOGLE_CHROME_BIN ||
                         process.env.CHROMIUM_PATH;
    if (envCandidate && fs.existsSync(envCandidate)) {
        return envCandidate;
    }

    // 2. Check platform-specific common locations
    const platform = process.platform;
    const candidates = [];

    if (platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            `${process.env.HOME}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
        );
    } else if (platform === 'linux') {
        candidates.push(
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium'
        );
    } else if (platform === 'win32') {
        const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
        const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const localAppData = process.env.LOCALAPPDATA || '';
        candidates.push(
            path.join(programFiles, 'Google\\Chrome\\Application\\chrome.exe'),
            path.join(programFilesX86, 'Google\\Chrome\\Application\\chrome.exe'),
            path.join(localAppData, 'Google\\Chrome\\Application\\chrome.exe')
        );
    }

    for (const cand of candidates) {
        if (cand && fs.existsSync(cand)) {
            return cand;
        }
    }

    // 3. Fallback: try PATH lookup via which/where
    try {
        const lookupCmd = platform === 'win32' ? 'where' : 'which';
        const binaryNames = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
        for (const bin of binaryNames) {
            try {
                const found = execSync(`${lookupCmd} ${bin}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n')[0];
                if (found && fs.existsSync(found)) return found;
            } catch (e) {}
        }
    } catch (e) {}

    // 4. Default platform fallback path
    if (platform === 'darwin') {
        return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    } else if (platform === 'linux') {
        return '/usr/bin/google-chrome';
    }
    return 'chrome';
}

/**
 * Launches Headless Chrome and connects via WebSocket CDP
 */
export async function launchHeadlessChrome(serverUrl, initialPath = '/index.html') {
    const debugPort = 9223 + Math.floor(Math.random() * 500);
    const tmpDir = `/tmp/chrome_test_${debugPort}`;
    const chromePath = findChromeExecutable();

    const chrome = spawn(chromePath, [
        '--headless',
        `--remote-debugging-port=${debugPort}`,
        '--disable-gpu',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${tmpDir}`,
        `${serverUrl}${initialPath}`
    ], {
        stdio: ['ignore', 'ignore', 'pipe'],
        // 非 Windows 時開新的 process group，結束時連同 renderer 等子行程一起收掉
        detached: process.platform !== 'win32'
    });

    let stderrTail = '';
    chrome.stderr.on('data', (chunk) => { stderrTail = (stderrTail + chunk).slice(-2000); });
    let exited = false;
    chrome.on('exit', () => { exited = true; });

    const killChrome = () => {
        if (exited) return;
        try {
            if (process.platform !== 'win32') process.kill(-chrome.pid, 'SIGKILL');
            else chrome.kill('SIGKILL');
        } catch (e) {
            try { chrome.kill('SIGKILL'); } catch (e2) {}
        }
    };

    // 所有等待都要有上限：CI 上卡住時應該很快失敗並說明原因，而不是等到 job 逾時
    const withTimeout = (promise, ms, what) => {
        let timer;
        return Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms: ${what}`)), ms);
            })
        ]).finally(() => clearTimeout(timer));
    };

    let wsUrl = null;
    const deadline = Date.now() + 20000;
    while (!wsUrl && !exited && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 150));
        try {
            const res = await withTimeout(fetch(`http://127.0.0.1:${debugPort}/json/list`), 2000, 'GET /json/list');
            const pages = await res.json();
            const page = pages.find(p => p.type === 'page');
            if (page && page.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl;
        } catch (e) {}
    }

    if (!wsUrl) {
        killChrome();
        throw new Error(`Failed to connect to Headless Chrome on port ${debugPort}` +
            (exited ? ' (Chrome exited early)' : '') + `\n${stderrTail}`);
    }

    const ws = new WebSocket(wsUrl);
    let msgId = 1;
    const callbacks = new Map();

    const failAll = (reason) => {
        for (const cb of callbacks.values()) cb({ error: { message: reason } });
        callbacks.clear();
    };

    ws.onmessage = (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.id && callbacks.has(msg.id)) {
            callbacks.get(msg.id)(msg);
            callbacks.delete(msg.id);
        }
    };
    ws.onclose = () => failAll('CDP WebSocket closed');
    chrome.on('exit', (code, signal) => failAll(`Chrome exited (code ${code}, signal ${signal})\n${stderrTail}`));

    const send = (method, params = {}) => {
        const id = msgId++;
        return withTimeout(new Promise((resolve, reject) => {
            callbacks.set(id, (res) => {
                if (res.error) reject(new Error(res.error.message || JSON.stringify(res.error)));
                else resolve(res.result);
            });
            ws.send(JSON.stringify({ id, method, params }));
        }), 15000, `CDP ${method}`).finally(() => callbacks.delete(id));
    };

    try {
        await withTimeout(new Promise((resolve, reject) => {
            ws.onopen = resolve;
            ws.onerror = () => reject(new Error('CDP WebSocket error'));
        }), 10000, 'CDP WebSocket open');
    } catch (e) {
        killChrome();
        throw e;
    }
    await send('Runtime.enable');
    await send('Page.enable');

    // Wait a brief moment for page initialization scripts to run
    await new Promise(r => setTimeout(r, 600));

    const evaluate = async (expression) => {
        const res = await send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: true
        });
        return res?.result?.value;
    };

    const close = async () => {
        try { ws.close(); } catch (e) {}
        killChrome();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    };

    return { ws, send, evaluate, close };
}
