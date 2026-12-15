// node test.js: starts a throwaway Drop on port 8099 (temp folders, no Tailscale) and checks the basics.
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawn } = require('child_process');

const PORT = 8099, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-test-')), DIR = path.join(tmp, 'files');
const req = (method, url, { body, headers = {} } = {}) => new Promise((ok, no) => {
  const r = http.request({ port: PORT, method, path: url, headers: { host: `localhost:${PORT}`, ...headers } }, res => {
    let s = ''; res.on('data', c => s += c).on('end', () => ok({ code: res.statusCode, body: s }));
  }).on('error', no);
  r.end(body);
});

// ProgramFiles points nowhere, so Drop can't find tailscale.exe and runs on localhost only
const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  env: { ...process.env, PORT, DATA: path.join(tmp, 'data'), DROP_DIR: DIR, ProgramFiles: tmp },
});
server.stdout.once('data', async () => {
  try {
    assert.equal((await req('GET', '/')).code, 200);
    assert.equal((await req('GET', '/items', { headers: { host: `evil.example:${PORT}` } })).code, 403, 'DNS rebinding');
    assert.equal((await req('POST', '/text', { body: 'hi', headers: { 'sec-fetch-site': 'cross-site' } })).code, 403, 'CSRF');

    assert.equal((await req('POST', '/text', { body: 'hello', headers: { 'sec-fetch-site': 'same-origin' } })).code, 204);
    assert.equal((await req('PUT', '/file?name=../../escape.txt', { body: 'file body' })).code, 204);
    assert.ok(fs.existsSync(path.join(DIR, 'escape.txt')), 'upload lands in the Drop folder, not above it');

    const items = JSON.parse((await req('GET', '/items')).body);
    assert.deepEqual(items.map(i => i.text ?? i.name), ['hello', 'escape.txt']);
    assert.equal((await req('GET', '/f/' + items[1].id)).body, 'file body');
    assert.equal((await req('DELETE', '/i/' + items[1].id)).code, 204);
    await new Promise(r => setTimeout(r, 100)); // the file is unlinked just after the reply
    assert.ok(!fs.existsSync(path.join(DIR, 'escape.txt')), 'delete removes the file');
    console.log('All checks passed.');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});
