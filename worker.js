// ============================================
// Cloudflare Worker — точка входа сайта Lara Lion.
// Раздаёт статический сайт (через binding ASSETS) и обслуживает
// два OAuth-эндпоинта для входа в Decap CMS:
//   /api/auth     — старт входа через GitHub
//   /api/callback — обмен кода на токен и возврат его в окно Decap
// ADMIN_ORIGIN — точный HTTPS origin редактора без пути и завершающего слеша.
// Указать отдельно, даже если админка и Worker опубликованы на одном домене.
//
// Секреты задаются в настройках Worker (Cloudflare → Settings →
// Variables and Secrets):
//   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET — из GitHub OAuth App.
// ============================================

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === '/api/auth' || url.pathname === '/api/callback') {
            return handleOAuth(request, env, url);
        }
        // Всё остальное — статический сайт (HTML/CSS/JS/изображения).
        // Заголовки безопасности (Слой 2) добавляем только к статике;
        // ответы /api/* не трогаем — у callback свой инлайн-скрипт.
        const response = await env.ASSETS.fetch(request);
        return withSecurityHeaders(response, url);
    },
};

// Заголовки безопасности для статических ответов (Слой 2: настоящие HTTP-заголовки
// для Cloudflare/будущего laralion.ru; на GitHub Pages их аналог — CSP-мета в HTML).
function withSecurityHeaders(response, url) {
    const headers = new Headers(response.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('X-Frame-Options', 'SAMEORIGIN');
    headers.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // Строгую CSP НЕ применяем к /admin: Decap CMS (инлайн-стили, blob:, web workers,
    // запросы к api.github.com, внешний скрипт unpkg) под ней сломается.
    // Админка защищается SRI + noindex + входом через GitHub OAuth.
    if (!url.pathname.startsWith('/admin')) {
        headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    }
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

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
        || !env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
        return oauthResponse(503, 'Вход временно недоступен.');
    }

    const redirectURI = url.origin + '/api/callback';
    if (url.pathname === '/api/auth') {
        const state = crypto.randomUUID();
        const authUrl = new URL('https://github.com/login/oauth/authorize');
        authUrl.search = new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID,
            redirect_uri: redirectURI,
            scope: 'public_repo',
            state,
        });
        return oauthResponse(302, null, {
            Location: authUrl.toString(),
            'Set-Cookie': stateCookie(state),
        });
    }

    const params = url.searchParams;
    const state = params.get('state');
    const cookies = (request.headers.get('Cookie') || '').split(';')
        .map(part => part.trim()).filter(part => part.startsWith(STATE_COOKIE + '='));
    if (!state || params.getAll('state').length !== 1 || cookies.length !== 1
        || cookies[0] !== STATE_COOKIE + '=' + state) {
        return oauthResponse(400, 'Не удалось подтвердить сеанс. Начните вход заново.');
    }

    const fail = () => popup(env.ADMIN_ORIGIN, null);
    const code = params.get('code');
    if (params.has('error') || !code || params.getAll('code').length !== 1) return fail();
    try {
        const response = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            redirect: 'error',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'User-Agent': 'decap-cms-oauth',
            },
            body: JSON.stringify({
                client_id: env.GITHUB_CLIENT_ID,
                client_secret: env.GITHUB_CLIENT_SECRET,
                redirect_uri: redirectURI,
                code,
            }),
        });
        if (!response.ok) return fail();
        const result = await response.json();
        if (result?.error || typeof result?.access_token !== 'string' || !result.access_token.trim()) {
            return fail();
        }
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

function popup(origin, token) {
    const nonce = crypto.randomUUID();
    const status = token ? 'success' : 'error';
    const data = token ? { token, provider: 'github' } : { message: 'Не удалось выполнить вход.' };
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
