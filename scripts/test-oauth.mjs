// Offline only. Stub the provider and run the local callback script in a mock window.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// The Worker is an ES module; card-template.js in the same project uses CommonJS.
const source = readFileSync(new URL('../worker.js', import.meta.url), 'base64');
const { default: worker } = await import('data:text/javascript;base64,' + source);

const origin = 'https://cms.example';
const base = 'https://login.example';
const env = {
    ADMIN_ORIGIN: origin,
    GITHUB_CLIENT_ID: 'fixture',
    GITHUB_CLIENT_SECRET: 'example',
    ASSETS: { fetch: () => new Response('static') },
};
const calls = [];
let provider;
globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return provider();
};

async function request(path, { settings = env, cookie = '', method = 'GET' } = {}) {
    const req = new Request(base + path, { method, headers: { Cookie: cookie } });
    const res = await worker.fetch(req, settings);
    if (path.startsWith('/api/')) {
        assert.equal(res.headers.get('cache-control'), 'no-store');
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    }
    return res;
}

for (const value of [undefined, '*', 'https://*.example', 'http://cms.example', origin + '/admin/']) {
    const settings = { ...env, ADMIN_ORIGIN: value };
    assert.equal((await request('/api/auth', { settings })).status, 503);
    assert.equal((await request('/api/callback', { settings })).status, 503);
}
assert.equal((await request('/api/auth', { method: 'POST' })).status, 405);
const start = await request('/api/auth?provider=github&scope=repo');
assert.equal(start.status, 302);
const location = new URL(start.headers.get('location'));
assert.equal(location.origin, 'https://github.com');
assert.equal(location.searchParams.get('scope'), 'public_repo');
assert.equal(location.searchParams.get('redirect_uri'), base + '/api/callback');
const state = location.searchParams.get('state');
assert.ok(state);
const setCookie = start.headers.get('set-cookie');
for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) {
    assert.ok(setCookie.includes(flag));
}
const cookie = setCookie.split(';')[0];
assert.equal(cookie, '__Host-oauth_state=' + state);
const path = '/api/callback?state=' + state;
const callback = path + '&code=fixture';
assert.equal((await request(callback)).status, 400);
assert.equal((await request('/api/callback?state=mismatch', { cookie })).status, 400);
assert.equal((await request(callback + '&state=second', { cookie })).status, 400);
assert.equal((await request(path, { cookie })).status, 401);
assert.equal((await request(callback + '&error=denied', { cookie })).status, 401);
assert.equal(calls.length, 0);

async function checkPopup(response, status) {
    assert.equal(response.status, status);
    assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
    const html = await response.text();
    assert.ok(!html.includes('private-provider-error'));
    const [, nonce, script] = html.match(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/);
    assert.ok(response.headers.get('content-security-policy').includes("'nonce-" + nonce + "'"));

    const messages = [];
    const opener = { postMessage: (data, address) => messages.push([data, address]) };
    const window = new EventTarget();
    window.opener = opener;
    vm.runInNewContext(script, { window }, { timeout: 1000 });
    const handshake = 'authorizing:github';
    const reply = (fields = {}) => window.dispatchEvent(Object.assign(
        new Event('message'), { origin, source: opener, data: handshake }, fields,
    ));
    reply({ source: {} });
    reply({ origin: 'https://other.example' });
    reply({ data: 'unexpected' });
    assert.deepEqual(messages, [[handshake, origin]]);
    reply();
    reply();
    assert.equal(messages.length, 2);
    assert.equal(messages[1][1], origin);
    const prefix = 'authorization:github:' + (status === 200 ? 'success:' : 'error:');
    assert.ok(messages[1][0].startsWith(prefix));
    return JSON.parse(messages[1][0].slice(prefix.length));
}

const fixture = "local'</script>\u2028";
provider = () => Response.json({ access_token: fixture });
const success = await checkPopup(await request(callback, { cookie }), 200);
assert.deepEqual(success, { token: fixture, provider: 'github' });
assert.equal(calls.length, 1);
assert.equal(calls[0].url, 'https://github.com/login/oauth/access_token');
assert.equal(calls[0].options.redirect, 'error');
assert.equal(JSON.parse(calls[0].options.body).redirect_uri, base + '/api/callback');
for (provider of [
    () => Response.json({ error: 'private-provider-error' }),
    () => Response.json({ access_token: 'fixture' }, { status: 403 }),
    () => Response.json({}),
    () => new Response('invalid JSON'),
    () => { throw new Error('private-provider-error'); },
]) {
    const error = await checkPopup(await request(callback, { cookie }), 401);
    assert.ok(error.message && !error.token);
}
for (const route of ['/', '/admin/']) {
    const res = await request(route, { settings: { ASSETS: env.ASSETS } });
    assert.equal(await res.text(), 'static');
    assert.equal(res.headers.has('content-security-policy'), route === '/');
}
console.log('Decap OAuth offline checks passed');
