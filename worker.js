// OAuth only. Other hosts and preview URLs must not handle authentication.
export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.origin !== 'https://laralion.amolkanov95.workers.dev' ||
            !['/api/auth', '/api/callback'].includes(url.pathname)) {
            return oauthResponse(404, 'Not found');
        }
        if (env.ADMIN_ORIGIN !== 'https://admin.laralion.duckdns.org') {
            return oauthResponse(503, 'Editor origin not configured');
        }
        return handleOAuth(request, env, url);
    },
};

const STATE_COOKIE = '__Host-oauth_state';

function stateCookie(state) {
    return `${STATE_COOKIE}=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${state ? 600 : 0};`;
}

function oauthResponse(status, body, extraHeaders = {}) {
    return new Response(body, {
        status,
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
            ...extraHeaders,
        },
    });
}

// Never infer the editor's origin from headers or query parameters.
function validOrigin(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === value && !url.hostname.includes('*');
    } catch {
        return false;
    }
}

async function handleOAuth(request, env, url) {
    if (request.method !== 'GET') return oauthResponse(405, 'Method not allowed', { Allow: 'GET' });
    if (url.protocol !== 'https:' || !validOrigin(env.ADMIN_ORIGIN)
        || !/^[1-9][0-9]*$/.test(env.GITHUB_APP_ID) || !env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        return oauthResponse(503, 'Вход временно недоступен.');
    }

    const redirectURI = url.origin + '/api/callback';
    if (url.pathname === '/api/auth') {
        const state = crypto.randomUUID();
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
        const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
        const authUrl = new URL('https://github.com/login/oauth/authorize');
        authUrl.search = new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID,
            redirect_uri: redirectURI,
            code_challenge: challenge, code_challenge_method: 'S256',
            state,
        });
        return oauthResponse(302, null, {
            Location: authUrl.toString(),
            'Set-Cookie': stateCookie(state + '.' + verifier),
        });
    }

    const params = url.searchParams;
    const state = params.get('state');
    const cookies = (request.headers.get('Cookie') || '').split(';')
        .map(part => part.trim()).filter(part => part.startsWith(STATE_COOKIE + '='));
    const parts = cookies[0]?.slice(STATE_COOKIE.length + 1).split('.') || [];
    if (!state || parts.length !== 2 || !/^[a-f0-9-]{72}$/.test(parts[1]) || params.getAll('state').length !== 1 || cookies.length !== 1
        || parts[0] !== state) {
        return oauthResponse(400, 'Не удалось подтвердить сеанс. Начните вход заново.');
    }

    // Only fixed stage labels may reach the editor. Never echo provider data.
    let stage = 'G01';
    const fail = () => popup(env.ADMIN_ORIGIN, null, stage);
    const code = params.get('code');
    if (params.has('error') || !code || params.getAll('code').length !== 1) return fail();
    try {
        stage = 'G02-NET';
        const response = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            // No redirect hops. Older Workers reject the 'error' option itself.
            redirect: 'manual',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json',
                'User-Agent': 'decap-cms-oauth',
            },
            body: new URLSearchParams({
                client_id: env.GITHUB_CLIENT_ID,
                client_secret: env.GITHUB_CLIENT_SECRET,
                redirect_uri: redirectURI,
                code, code_verifier: parts[1],
            }).toString(),
        });
        stage = response.ok ? 'G02-JSON' : 'G02-HTTP' + response.status;
        const result = await response.json();
        if (!response.ok || result?.error || typeof result?.access_token !== 'string' || !result.access_token.trim()) {
            if (response.ok) stage = 'G02-OTHER';
            switch (result?.error) {
                case 'incorrect_client_credentials': stage = 'G03'; break;
                case 'redirect_uri_mismatch': stage = 'G02-URI'; break;
                case 'bad_verification_code': stage = 'G02-CODE'; break;
                case 'incorrect_code_verifier': stage = 'G02-PKCE'; break;
                case 'unverified_user_email': stage = 'G02-EMAIL'; break;
            }
            return fail();
        }
        stage = 'G04';
        if (result.scope !== '' || !result.access_token.startsWith('ghu_')) return fail();
        stage = 'G05';
        if (!(result.expires_in > 0 && result.expires_in <= 28800)) return fail();
        if (!await permitted(result.access_token, env, value => { stage = value; })) return fail();
        return popup(env.ADMIN_ORIGIN, result.access_token);
    } catch {
        return fail();
    }
}

// Encode the entire string as a JavaScript literal, never as inline HTML.
function literal(value) {
    return JSON.stringify(value).replace(/</g, '\\u003c')
        .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function popup(origin, token, stage) {
    const nonce = crypto.randomUUID();
    const status = token ? 'success' : 'error';
    const data = token ? { token, provider: 'github' } : { message: 'Не удалось выполнить вход. ' + stage };
    const message = 'authorization:github:' + status + ':' + JSON.stringify(data);
    const body = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">
<title>Вход в Decap CMS</title></head><body>
<p>Если окно не закрылось, вернитесь в редактор и повторите вход.</p>
<script nonce="${nonce}">
(() => {
    const editor = window.opener;
    if (!editor || editor.closed) return;
    const origin = ${literal(origin)};
    const handshake = 'authorizing:github';
    function receive(event) {
        if (event.origin !== origin || event.source !== editor || event.data !== handshake) return;
        window.removeEventListener('message', receive);
        editor.postMessage(${literal(message)}, origin);
    }
    window.addEventListener('message', receive);
    editor.postMessage(handshake, origin);
})();
</script></body></html>`;
    return oauthResponse(token ? 200 : 401, body, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'nonce-" + nonce + "'",
        'Set-Cookie': stateCookie(''),
    });
}

async function permitted(token, env, mark) {
    const get = async (path) => {
        const res = await fetch('https://api.github.com' + path, {
            redirect:'manual',
            headers:{'User-Agent':'laralion-decap','Accept':'application/vnd.github+json',
                'Authorization':'Bearer ' + token,'X-GitHub-Api-Version':'2022-11-28'}
        });
        if (!res.ok || res.headers.has('link')) throw new Error('incomplete');
        return res.json();
    };
    mark('G06');
    const user = await get('/user');
    mark('G07');
    if (user.id !== 251777225 || user.login !== 'amolkanov95') return false;
    mark('G08');
    const installs = await get('/user/installations');
    mark('G09');
    if (installs.total_count !== 1 || installs.installations.length !== 1) return false;
    const inst = installs.installations[0];
    mark('G10');
    if (inst.account.id !== user.id || String(inst.app_id) !== env.GITHUB_APP_ID) return false;
    mark('G11');
    if (inst.repository_selection !== 'selected' || inst.suspended_at) return false;
    mark('G12');
    if (inst.permissions.contents !== 'write' || inst.permissions.metadata !== 'read' ||
        Object.keys(inst.permissions).length !== 2 || !Number.isSafeInteger(inst.id)) return false;
    mark('G13');
    const repos = await get('/user/installations/' + inst.id + '/repositories');
    mark('G14');
    return repos.total_count === 1 && repos.repositories.length === 1 &&
        repos.repositories[0].id === 1257429811 &&
        repos.repositories[0].full_name === 'amolkanov95/laralion';
}
