// ============================================
// ПРЕ-РЕНДЕР КАТАЛОГА (SEO/GEO — задача 3.2 ТЗ)
// Источники: products.json, content/*.json и scripts/templates/.
//   1) статические карточки товаров в index.html (маркеры prerender:cards) —
//      fallback для поисковых и ИИ-краулеров без JS; клиентский рендер
//      перерисовывает грид после загрузки, поэтому расхождений не бывает;
//   2) JSON-LD ItemList/Product/AggregateOffer в <head> (маркеры prerender:jsonld);
//   3) llms.txt — описание бизнеса и каталога для ИИ-агентов.
// Разметку карточки даёт js/card-template.js — общий шаблон с браузером.
// Запуск: node scripts/prerender-catalog.mjs (локально и в CI при изменении
// products.json — см. .github/workflows/prerender.yml).
// ============================================

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSite } from './render-site.mjs';
import validateProducts from './validate-products.cjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cardHTML } = require('../js/card-template.js');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Фактический адрес сайта. При привязке домена laralion.ru заменить здесь
// и в <head> index.html, sitemap.xml, robots.txt (см. спеку, раздел «Домен»).
const ORIGIN = 'https://laralion.duckdns.org';

const data = JSON.parse(readFileSync(join(ROOT, 'products.json'), 'utf8'));
validateProducts(data.products);
const site = renderSite(ORIGIN);
const { settings, contacts } = site;
const products = data.products
    .filter((p) => p && p.published !== false);

// Guard: при битом/пустом products.json останавливаемся с ошибкой,
// чтобы автозапуск в CI не закоммитил главную с пустым каталогом.
if (!products.length) {
    throw new Error('products.json: 0 опубликованных товаров — пре-рендер остановлен');
}

// Пути фото в статике — относительные ('./collections/...'): работают и на
// корне домена (Cloudflare/Netlify/localhost), и в подпапке GitHub Pages.
const relAsset = (p) => (p && p.startsWith('/') && !p.startsWith('//')) ? '.' + p : p;
const absAsset = (p) => {
    if (!p) return '';
    if (/^https?:\/\//i.test(p)) return p;
    return ORIGIN + (p.startsWith('/') ? p : '/' + p);
};

// --- JSON-LD: логика перенесена из удалённого js/seo-jsonld.js ---
const firstImage = (product) => {
    const colors = Array.isArray(product.colors) ? product.colors : [];
    if (colors.length) {
        const imgs = Array.isArray(colors[0].images) ? colors[0].images : [];
        if (imgs[0]) return imgs[0];
    }
    if (product.mainImage) return product.mainImage;
    const images = Array.isArray(product.images) ? product.images : [];
    return images[0] || '';
};

const truncate = (str, max) => {
    const s = String(str || '').trim();
    return s.length > max ? s.slice(0, max).trimEnd() + '…' : s;
};

// Число из строки цены: «от 7 400 ₽» → 7400. Если цифр нет — null.
const parsePrice = (price) => {
    const digits = String(price || '').replace(/[^0-9]/g, '');
    if (!digits) return null;
    const num = parseInt(digits, 10);
    return Number.isFinite(num) ? num : null;
};

const buildProduct = (product) => {
    const item = {
        '@type': 'Product',
        name: String(product.name || ''),
        description: truncate(product.shortDescription || product.fullDescription, 300),
        brand: { '@type': 'Brand', name: settings.name }
    };
    const image = absAsset(firstImage(product));
    if (image) item.image = image;
    const lowPrice = parsePrice(product.price);
    if (lowPrice != null) {
        const sizes = Array.isArray(product.sizes) ? product.sizes : [];
        item.offers = {
            '@type': 'AggregateOffer',
            priceCurrency: 'RUB',
            lowPrice: lowPrice,
            offerCount: Math.max(1, sizes.length),
            availability: 'https://schema.org/InStock'
        };
    }
    return item;
};

const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: products.map((product, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        item: buildProduct(product)
    }))
};

// --- Замена содержимого между HTML-маркерами (идемпотентно) ---
const replaceBetween = (source, startMark, endMark, content) => {
    const start = source.indexOf(startMark);
    const end = source.indexOf(endMark);
    if (start === -1 || end === -1 || end < start) {
        throw new Error(`Маркеры ${startMark} … ${endMark} не найдены в index.html`);
    }
    return source.slice(0, start + startMark.length) + content + source.slice(end);
};

let html = site.html;

const cardsHTML = products.map((p) => cardHTML(p, relAsset)).join('') + '\n                    ';
html = replaceBetween(html, '<!-- prerender:cards:start -->', '<!-- prerender:cards:end -->', cardsHTML);

// «<» экранируем юникод-эскейпом \u003c (валидный JSON): строка вида «</script>»
// в описании товара из CMS иначе молча оборвала бы <script>-блок в head;
// заодно защищает HTML-маркеры пре-рендера от коллизий со строками данных.
const jsonLdHTML = '\n    <script type="application/ld+json">\n'
    + JSON.stringify(jsonLd, null, 2).replace(/</g, '\\u003c')
    + '\n    </script>\n    ';
html = replaceBetween(html, '<!-- prerender:jsonld:start -->', '<!-- prerender:jsonld:end -->', jsonLdHTML);



// --- llms.txt ---
const catalogLines = products.map((p) =>
    `- ${p.name} — ${p.price || 'цена по запросу'} — ${p.shortDescription || truncate(p.fullDescription, 120)}`
).join('\n');

const llms = `# ${settings.name} — премиальный домашний текстиль из варёного хлопка (${contacts.city})

Ателье ${settings.name} шьёт постельное бельё с рюшами и кружевом из 100% варёного
хлопка, кухонный текстиль и продаёт ткани. Индивидуальный пошив по меркам
заказчика (в среднем ~3 дня) и готовые комплекты. Фирменная подарочная
упаковка включена в стоимость каждого комплекта.

Сайт: ${ORIGIN}/

## Каталог
${catalogLines}

## Контакты
- Адрес: ${contacts.postal}, ${contacts.city}, ${contacts.street}
- Телефон: ${site.formattedPhone}
- Email: ${contacts.email}
- Режим работы: Пн–Пт ${site.startTime}–${site.endTime}, Сб–Вс ${contacts.weekend.replace("договоренности","договорённости")}
- Ozon: ${contacts.ozon}
- Avito: ${site.avito}
- VK: ${contacts.vk}

## Услуги и доставка
- Индивидуальный пошив постельного белья по размерам заказчика
- Доставка: СДЭК, Почта России, Авито-доставка, службы маркетплейсов
`;

// Все проверки и рендер завершены до записи. Сохраняем окончания строк рабочей копии.
for (const [file, body] of Object.entries({...site.outputs, 'index.html':html, 'llms.txt':llms})) {
    const path = join(ROOT, file);
    const previous = readFileSync(path, 'utf8');
    const next = previous.includes('\r\n') ? body.replace(/\r?\n/g, '\r\n') : body;
    if (previous !== next) writeFileSync(path, next);
}

console.log(`Пре-рендер готов: ${products.length} товаров (index.html, llms.txt).`);
