// Drop: a shared tray for your devices. Runs on your main PC; Tailscale Serve publishes it at
// https://<this-pc>.<your-tailnet>.ts.net, so only your own devices can open it. No npm packages (Node 18+).
//   install.cmd                   set it up on the main PC (runs: node server.js --install)
//   node server.js                run in this console
//   node server.js --background   run hidden and restart it if it ever stops (what Windows startup uses)
//   node server.js --make-setup <out.cmd> --from <url>
//                                 one-file installer that moves Drop to another PC, copying the items from <url>
//   node server.js --import <url> copy the items (and files) from another Drop into this one
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { pipeline } = require('stream'), { spawn, execFile, execFileSync } = require('child_process'), { randomBytes } = require('crypto');

const PORT = +process.env.PORT || 8080, ALREADY_RUNNING = 3; // exit code
const DATA = process.env.DATA || path.join(__dirname, 'data'), DB = path.join(DATA, 'state.json');
const DIR = process.env.DROP_DIR || path.join(os.homedir(), 'Downloads', 'Drop');
const TAILSCALE = path.join(process.env.ProgramFiles || '', 'Tailscale', 'tailscale.exe');
// windowsHide: Drop runs without a console, so otherwise Windows flashes a new console window for every call
// timeout: a stuck tailscale.exe must not hold up Drop's requests
const tailscale = (...args) => new Promise((ok, no) => execFile(TAILSCALE, args, { windowsHide: true, timeout: 10e3 }, (e, out) => e ? no(e) : ok(out)));

const args = process.argv.slice(2), arg = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
if (args.includes('--install')) install(arg('--from'));
else if (args.includes('--import')) importFrom(arg('--import'));
else if (args.includes('--make-setup')) fs.writeFileSync(arg('--make-setup'), setupCmd(arg('--from')));
else if (args.includes('--background')) spawn(process.execPath, [__filename, '--keep'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
else if (args.includes('--keep')) keep();
else serve();

// Restarts Drop whenever it stops, and keeps its output (including why it stopped) in data/drop.log.
// ponytail: the log only grows by a line per start plus any crash, so it is never trimmed.
function keep() {
  fs.mkdirSync(DATA, { recursive: true });
  const run = () => {
    const log = fs.openSync(path.join(DATA, 'drop.log'), 'a');
    spawn(process.execPath, [__filename], { stdio: ['ignore', log, log], windowsHide: true })
      .on('exit', code => { if (code !== ALREADY_RUNNING) setTimeout(run, 3000); });
    fs.closeSync(log);
  };
  run();
}

// Reserves a free file name in DIR and opens it. 'wx' is atomic, so parallel same-name uploads can't collide.
function claim(name) {
  // basename kills ../ traversal; the regex drops characters Windows rejects
  name = path.basename(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'file';
  const p = path.parse(name);
  for (let n = 0, f = name; ; f = `${p.name} (${++n})${p.ext}`) {
    try { return { fd: fs.openSync(path.join(DIR, f), 'wx'), name: f }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

// Copies the items (and their files) from another Drop, e.g. the PC that ran Drop before. Skips ones already here.
async function importFrom(from) {
  const items = await (await fetch(`${from}/items`)).json();
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(DIR, { recursive: true });
  let st = { items: [] };
  try { st = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
  let copied = 0;
  for (const i of items.filter(i => !st.items.some(x => x.id === i.id))) {
    if (i.name) {
      const r = await fetch(`${from}/f/${i.id}`);
      if (!r.ok) { console.log(`Skipped ${i.name} (${r.status})`); continue; }
      const { fd, name } = claim(i.name);
      fs.writeFileSync(fd, Buffer.from(await r.arrayBuffer()));
      fs.closeSync(fd);
      i.name = name;
    }
    st.items.push(i);
    copied++;
  }
  st.items.sort((a, b) => a.t - b.t);
  fs.writeFileSync(DB, JSON.stringify({ items: st.items }));
  console.log(`Copied ${copied} item(s) from ${from}.`);
}

function serve() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(DIR, { recursive: true });
  let st = { items: [] };
  try { st = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}

  const clients = new Set();
  const feed = () => `data: ${JSON.stringify(st.items)}\n\n`;
  const save = () => { fs.writeFileSync(DB, JSON.stringify(st)); clients.forEach(r => r.write(feed())); };
  // heartbeat: pages treat 40 s of silence as a dead connection (iPhones drop them without telling the page)
  setInterval(() => clients.forEach(r => r.write('event: ping\ndata: 1\n\n')), 15e3).unref();
  const add = item => { st.items.push({ id: randomBytes(6).toString('hex'), t: Date.now(), ...item }); save(); };

  // Your Tailscale devices, refreshed at most every 15 s by one tailscale.exe call at a time. Requests get the last
  // answer straight away instead of waiting on it: a slow tailscale.exe used to stall every upload and /info behind it.
  let net = { at: 0 }, pending;
  const refreshNet = () => tailscale('status', '--json').then(out => {
    const s = JSON.parse(out);
    const dev = (p, self) => ({ name: (p.DNSName || p.HostName).split('.')[0], os: p.OS, ips: p.TailscaleIPs || [], online: self || p.Online });
    net = { at: Date.now(), url: 'https://' + s.Self.DNSName.replace(/\.$/, ''), self: dev(s.Self, true),
      devices: [dev(s.Self, true), ...Object.values(s.Peer || {}).map(p => dev(p, false))] };
  }).catch(() => {
    net = net.devices?.length ? { ...net, at: Date.now() } : { at: Date.now(), url: `http://localhost:${PORT}`, self: { name: os.hostname() }, devices: [] };
  }).finally(() => pending = null);
  const tsInfo = async () => {
    if (Date.now() - net.at >= 15e3) pending ??= refreshNet();
    if (!net.self) await pending; // only the very first request waits
    return net;
  };
  const who = async req => { // Tailscale Serve sends the sender's Tailscale IP; no header means this PC itself
    const n = await tsInfo(), ip = req.headers['x-forwarded-for'];
    return ip ? n.devices.find(d => d.ips.includes(ip))?.name || 'another device' : n.self.name;
  };

  const readText = (req, max = 1e6) => new Promise((ok, no) => {
    let s = '';
    req.setEncoding('utf8').on('data', c => { s += c; if (s.length > max) { no(new Error('too big')); req.destroy(); } })
      .on('end', () => ok(s));
  });

  const manifest = JSON.stringify({
    name: 'Drop', short_name: 'Drop', start_url: '/', display: 'standalone', background_color: '#f3f4f7', theme_color: '#f3f4f7',
    icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });

  async function handle(req, res) {
    const u = new URL(req.url, 'http://x');
    const end = (code, body = '', type = 'text/plain') => (res.writeHead(code, { 'Content-Type': type }), res.end(body));
    // Only this PC's own names get in. A web page whose domain is pointed at 127.0.0.1 (DNS rebinding) would
    // otherwise read your items, and any site you visit could post notes here (CSRF).
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$|\.ts\.net(:\d+)?$/.test(req.headers.host || '')) return end(403);
    if (req.method !== 'GET' && /^(cross|same)-site$/.test(req.headers['sec-fetch-site'] || '')) return end(403);
    const file = (f, type) => end(200, fs.readFileSync(path.join(__dirname, f)), type);
    const [, route, id] = u.pathname.split('/');
    const item = st.items.find(i => i.id === id);

    if (req.method === 'GET' && u.pathname === '/') return file('index.html', 'text/html; charset=utf-8');
    if (u.pathname === '/manifest.json') return end(200, manifest, 'application/manifest+json');
    if (/^\/icon-(192|512)\.png$/.test(u.pathname)) return file(u.pathname.slice(1), 'image/png');
    // a one-file installer that moves Drop to another of your PCs, bringing these items along
    if (u.pathname === '/setup.cmd') return end(200, setupCmd((await tsInfo()).url), 'application/octet-stream');

    if (u.pathname === '/info') {
      const n = await tsInfo();
      const devices = n.devices.map(({ ips, ...d }) => d);
      return end(200, JSON.stringify({ url: n.url, devices, you: await who(req), hub: n.self.name, dir: DIR }), 'application/json');
    }

    if (u.pathname === '/items') return end(200, JSON.stringify(st.items), 'application/json');

    if (u.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return res.write(feed());
    }

    if (req.method === 'POST' && u.pathname === '/text') {
      const text = await readText(req);
      if (text.trim()) add({ text, from: await who(req) });
      return end(204);
    }

    if (req.method === 'PUT' && u.pathname === '/file') {
      const from = await who(req), { fd, name: f } = claim(u.searchParams.get('name'));
      const ws = fs.createWriteStream(null, { fd });
      return pipeline(req, ws, err => {
        if (err) { fs.unlink(path.join(DIR, f), () => {}); return end(500); }
        // this callback runs outside handle()'s catch, so an error here would otherwise take Drop down
        try { add({ name: f, type: req.headers['content-type'] || '', size: ws.bytesWritten, from }); end(204); }
        catch (e) { console.error(new Date().toISOString(), e); end(500); } // the file itself stays in Downloads\Drop
      });
    }

    if (req.method === 'GET' && route === 'f' && item?.name) {
      const inline = /^image\/(?!svg)/.test(item.type); // svg would run scripts if opened directly
      res.writeHead(200, {
        'Content-Type': inline ? item.type : 'application/octet-stream',
        'Content-Length': item.size,
        // an item's file never changes, so browsers keep it instead of downloading every photo again on each update
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(item.name)}`,
      });
      return fs.createReadStream(path.join(DIR, item.name)).on('error', () => res.destroy()).pipe(res);
    }

    if (req.method === 'DELETE' && route === 'i' && item) {
      st.items = st.items.filter(i => i !== item);
      if (item.name) fs.unlink(path.join(DIR, item.name), () => {});
      save();
      return end(204);
    }

    end(404);
  }

  http.createServer((req, res) => handle(req, res).catch(e => {
    console.error(new Date().toISOString(), e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }))
    .on('error', e => { if (e.code !== 'EADDRINUSE') throw e; console.log('Drop is already running.'); process.exit(ALREADY_RUNNING); })
    // localhost only: Tailscale Serve is the single way in, so nothing else on any network can reach it
    .listen(PORT, '127.0.0.1', () => console.log(`${new Date().toISOString()} Drop is running on http://localhost:${PORT}, files go to ${DIR}`));
}

// One-file installer: Drop's files ride inside it as base64 lines after `exit /b`, where cmd never reads.
function setupCmd(from) {
  return [
  '@echo off',
  'rem Installs Drop on this PC. Everything it needs is inside this file.',
  'where node >nul 2>&1 || (echo Drop needs Node.js. Install it from https://nodejs.org, then run this again. & pause & exit /b 1)',
  `powershell -NoProfile -Command "$d = Join-Path $env:LOCALAPPDATA 'Drop'; New-Item -ItemType Directory -Force $d | Out-Null; $n = $null; ` +
    `foreach ($l in [IO.File]::ReadLines('%~f0')) { if ($l.StartsWith('::file ')) { $n = $l.Substring(7) } ` +
    `elseif ($n) { [IO.File]::WriteAllBytes((Join-Path $d $n), [Convert]::FromBase64String($l.Substring(2))); $n = $null } }"`,
  `node "%LOCALAPPDATA%\\Drop\\server.js" --install${from ? ` --from ${from}` : ''}`,
  'pause',
  'exit /b',
  ...['server.js', 'index.html', 'icon-192.png', 'icon-512.png']
    .flatMap(f => [`::file ${f}`, '::' + fs.readFileSync(path.join(__dirname, f)).toString('base64')]),
  ].join('\r\n');
}

async function install(from) {
  if (!fs.existsSync(TAILSCALE)) return console.log('Install Tailscale first (https://tailscale.com/download), sign in, then run this again.');
  const APP = path.join(process.env.LOCALAPPDATA, 'Drop');
  const q = s => `'${s.replace(/'/g, "''")}'`; // PowerShell quoting
  console.log('Setting up Drop...');

  // stop an older Drop, drop the old version's shortcuts, start Drop with Windows
  execFileSync('powershell', ['-NoProfile', '-Command', [
    '$w = New-Object -ComObject WScript.Shell',
    `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.ProcessId -ne ${process.pid} -and $_.CommandLine -like '*\\Drop\\*.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    `foreach ($f in 'Desktop', 'Programs') { $p = [Environment]::GetFolderPath($f) + '\\Drop.lnk'; if ((Test-Path $p) -and $w.CreateShortcut($p).TargetPath -like '*node.exe') { Remove-Item $p } }`,
    `$l = $w.CreateShortcut([Environment]::GetFolderPath('Startup') + '\\Drop.lnk'); $l.TargetPath = ${q(process.execPath)}; $l.Arguments = 'server.js --background'; $l.WorkingDirectory = ${q(APP)}; $l.WindowStyle = 7; $l.Save()`,
  ].join('; ')], { stdio: 'inherit' });

  fs.mkdirSync(APP, { recursive: true });
  if (path.resolve(__dirname) !== path.resolve(APP))
    for (const f of ['server.js', 'index.html', 'icon-192.png', 'icon-512.png']) fs.copyFileSync(path.join(__dirname, f), path.join(APP, f));
  for (const f of ['connect.js', 'icon.png', 'drop.ico']) // leftovers from v1
    try { fs.unlinkSync(path.join(APP, f)); } catch (e) { if (e.code !== 'ENOENT') console.log(`Could not remove old ${f} (${e.code}); it is unused and safe to delete.`); }
  if (from) { // before Drop starts, so it loads the copied items
    console.log(`Copying your items from ${from}...`);
    try { await importFrom(from); }
    catch (e) { console.log(`Could not copy them (${e.message}). Drop starts empty; the items are still on the other PC.`); }
  }
  spawn(process.execPath, [path.join(APP, 'server.js'), '--keep'], { cwd: APP, detached: true, stdio: 'ignore', windowsHide: true }).unref();

  console.log('\nTurning on your private https address in Tailscale. If a link appears, open it and click Enable.');
  try { execFileSync(TAILSCALE, ['serve', '--bg', String(PORT)], { stdio: 'inherit' }); }
  catch { return console.log('\nTailscale could not turn on the address. Right-click this installer, choose "Run as administrator", and try again.'); }

  const url = 'https://' + JSON.parse(execFileSync(TAILSCALE, ['status', '--json'])).Self.DNSName.replace(/\.$/, '');
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  console.log(`\nDrop is ready at ${url}\n` +
    'It is open in your browser now: click "Install app" on the page to give it its own window.\n' +
    'Drop starts by itself with Windows. Received files are saved in Downloads\\Drop.');
}
