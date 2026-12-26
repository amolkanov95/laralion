import { readFileSync } from 'node:fs';
import validate from './validate-products.cjs';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8').replace(/\r\n/g, '\n');
const load = name => JSON.parse(read('content/' + name + '.json'));
const esc = s => s.replace(/[&<>"']/g, ch =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch]);
const mime = path => 'image/' + path.split('.').pop().toLowerCase().replace(/^jpg$/, 'jpeg');

function text(v, key) {
    if (typeof v !== 'string' || !v.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))
        throw new Error('Проверьте текст поля ' + key);
    return v;
}

function schema(value) {
    return JSON.stringify(value,null,2).replace(/</g,'\\u003c')
        .replace(/"dayOfWeek": \[[^\]]+\]/, block => block.replace(/\s+/g,'').replace(':',': '))
        .replace(/"acceptedAnswer": \{\n\s*"@type": "Answer",\n\s*"text": (.+)\n\s*\}/g,
            (_,answer) => '"acceptedAnswer": { "@type": "Answer", "text": ' + answer + ' }')
        .replace(/^/gm,'    ');
}

function faqMarkup(rows) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('Нужен хотя бы один вопрос');
    const seen = new Set();
    const mainEntity = rows.map(({question,answer}) => {
        const key = text(question, 'faq.question').trim().toLowerCase();
        if (seen.has(key)) throw new Error('Вопросы FAQ не должны повторяться');
        seen.add(key);
        return {'@type':'Question',name:question,acceptedAnswer:{'@type':'Answer',text:text(answer,'faq.answer')}};
    });
    return {
        faqJSON: schema({'@context':'https://schema.org','@type':'FAQPage',mainEntity}),
        faqHTML: rows.map(({question,answer}) => [
            '                <details class="faq-item">',
            '                    <summary class="faq-question">'+esc(question)+'</summary>',
            '                    <p class="faq-answer">'+esc(answer)+'</p>',
            '                </details>'
        ].join('\n')).join('\n\n')
    };
}

export function renderSite(origin) {
    const home = load('home'), contacts = load('contacts'), faq = load('faq'), settings = load('settings');
    const c = contacts;
    for (const k of ['city','street','postal','email','phone','weekend','opens','closes','map','avito','vk','ozon'])
        text(c[k], 'contacts.' + k);
    for (const k of ['district','floor','headerVk']) if (c[k]) text(c[k], k);
    c.headerVk ||= c.vk;
    for (const [k, hosts] of Object.entries({...validate.hosts, headerVk:validate.hosts.vk, map:['yandex.ru','yandex.com','ya.ru']}))
        validate.marketplaceLink(c[k], 'contacts.' + k, hosts);
    if (!/^[^\s@<>?&#]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(c.email)) throw new Error('Некорректный email');
    if (!/^(?:\+7|8)[\d ()-]+$/.test(c.phone) || c.phone.replace(/\D/g,'').length !== 11)
        throw new Error('Укажите российский номер с +7 или 8 и десятью цифрами');
    const digits = c.phone.replace(/\D/g,'').slice(1);
    const telephone = '+7' + digits;
    const formattedPhone = '+7 ' + digits.match(/^(\d{3})(\d{3})(\d{2})(\d{2})$/).slice(1).join(' ');
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (!time.test(c.opens) || !time.test(c.closes) || c.opens >= c.closes)
        throw new Error('Проверьте время работы в будни');
    const startTime = c.opens.replace(/^0/,''), endTime = c.closes.replace(/^0/,'');
    const addressTop = [c.postal,c.city,c.district].filter(Boolean).join(', ');
    const addressBottom = [c.street,c.floor].filter(Boolean).join(', ');
    const avito = c.avito.replace(/\?src=sharing$/, '');
    const media = [settings.logo, settings.share, home.hero.desktop, home.hero.mobile,
        home.step1.photo, home.step2.photo, home.step3.photo, home.about.photo, home.gift.bag, home.gift.box];
    media.forEach((v,i) => validate.image(v, 'media[' + i + ']'));
    for (const n of [settings.width,settings.height])
        if (!Number.isSafeInteger(n) || n < 1) throw new Error('Неверные размеры изображения');
    const shareURL = origin + settings.share;
    const store = {
        '@context':'https://schema.org', '@type':'HomeGoodsStore', name:settings.name, image:shareURL,
        '@id':origin + '/#localbusiness', url:origin + '/', telephone, email:c.email, priceRange:'$$',
        address:{'@type':'PostalAddress', streetAddress:c.street, addressLocality:c.city, postalCode:c.postal, addressCountry:'RU'},
        openingHoursSpecification:{
            '@type':'OpeningHoursSpecification', dayOfWeek:['Monday','Tuesday','Wednesday','Thursday','Friday'],
            opens:c.opens, closes:c.closes
        },
        sameAs:[c.vk,c.ozon,avito]
    };
    const raw = {storeJSON:schema(store), ...faqMarkup(faq.items)};
    const values = {home,contacts,faq,settings,telephone,addressTop,addressBottom,startTime,endTime,
        shareURL,shareType:mime(settings.share),width:String(settings.width),height:String(settings.height),
        mobileType:mime(home.hero.mobile),desktopType:mime(home.hero.desktop)};
    // Only the three blocks constructed above contain markup. Editor fields are plain text.
    const render = file => read('scripts/templates/' + file).replace(/\{\{([\w.]+)\}\}/g, (_, key) => {
        if (Object.hasOwn(raw,key)) return raw[key];
        const value = key.split('.').reduce((obj,k) => obj?.[k], values);
        const escaped = esc(text(value, key));
        return key === 'home.gift.body' ? escaped.replace(/\r?\n/g, '\n                        ') : escaped;
    });
    const manifest = JSON.parse(read('site.webmanifest'));
    manifest.name = manifest.short_name = settings.name;
    manifest.description = text(settings.appDescription, 'settings.appDescription');
    let masks = 0;
    const header = read('css/header.css').replace(/(mask-image:\s*url\()\.\.\/(?:images|collections)\/[^)]+(?=\))/g,
        (_,prefix) => { masks++; return prefix + '..' + settings.logo; });
    if (masks !== 2) throw new Error('Проверьте маску логотипа в css/header.css');
    return {
        html:render('index.html'), settings, contacts, formattedPhone, startTime, endTime, avito,
        outputs:{'404.html':render('404.html'), 'css/header.css':header,
            'site.webmanifest':JSON.stringify(manifest,null,2)}
    };
}
