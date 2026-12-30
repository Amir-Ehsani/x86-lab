import { app, BrowserWindow, Menu, net, protocol, shell } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const home = 'x86lab://app/index.html';
const intelManuals = 'https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html';
const authorSite = 'https://amir-ehsani.xyz/';
const routes = new Set([
  '/index.html', '/styles.css', '/app.js', '/cpu.js', '/machine.js', '/entrance.js', '/chip.svg',
  '/assets/motion/motion.css',
  '/node_modules/@alexaltea/keystone-js/dist/keystone.js',
  '/node_modules/@alexaltea/keystone-js/dist/keystone.wasm',
  '/node_modules/@alexaltea/unicorn-js/dist/unicorn_x86.js',
  '/node_modules/@alexaltea/capstone-js/dist/capstone.js',
  '/node_modules/@alexaltea/capstone-js/dist/capstone.wasm',
]);

protocol.registerSchemesAsPrivileged([{
  scheme: 'x86lab',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true },
}]);

if (process.env.X86_LAB_TEST_PROFILE && !app.isPackaged) {
  app.setPath('userData', process.env.X86_LAB_TEST_PROFILE);
}

function createWindow() {
  const win = new BrowserWindow({
    title: 'x86 Lab',
    width: 1440,
    height: 940,
    minWidth: 360,
    minHeight: 530,
    show: !process.env.X86_LAB_TEST_PROFILE || app.isPackaged,
    backgroundColor: '#0d1117',
    icon: join(root, 'assets', 'chip.ico'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url === intelManuals || url === authorSite || url === authorSite.slice(0, -1)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', event => {
    if (event.url.split('#')[0] !== home) event.preventDefault();
  });
  win.loadURL(home);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle('x86lab', async request => {
    const { hostname, pathname } = new URL(request.url);
    if (hostname !== 'app' || !routes.has(pathname)) return new Response('Not found', { status: 404 });
    const file = await net.fetch(pathToFileURL(join(root, pathname)).href);
    const headers = new Headers(file.headers);
    if (pathname.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    if (pathname.endsWith('.js')) headers.set('Content-Type', 'text/javascript');
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'none'");
    return new Response(file.body, { status: file.status, headers });
  });
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
}).catch(error => {
  console.error(error);
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
