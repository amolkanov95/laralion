"""Offline integration check. Run with Python 3, PyYAML, BeautifulSoup and Node 22.13+."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

import yaml
from bs4 import BeautifulSoup

SITE = Path(__file__).resolve().parents[1]
OUTPUT = ['index.html', '404.html', 'llms.txt', 'css/header.css', 'site.webmanifest']


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def check_fields(obj, fields):
    assert set(obj) <= {f['name'] for f in fields}
    for field in fields:
        key = field['name']
        if key not in obj:
            assert not field.get('required', True), key
        elif 'fields' in field:
            for child in (obj[key] if field['widget'] == 'list' else [obj[key]]):
                check_fields(child, field['fields'])


def test(root):
    for name in ['scripts', 'content', 'js', 'collections', 'images']:
        shutil.copytree(SITE / name, root / name)
    for name in OUTPUT + ['products.json']:
        (root / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(SITE / name, root / name)

    config = yaml.safe_load((SITE / 'admin/config.yml').read_bytes())
    files = {section['name']: section['files'][0] for section in config['collections']}
    assert set(files) == {'catalog', 'home', 'contacts', 'faq', 'settings'}
    paths = {name: root / info['file'] for name, info in files.items()}
    for name, info in files.items():
        check_fields(read(paths[name]), info['fields'])

    def snapshot():
        return [(root / f).read_bytes() for f in OUTPUT]

    def build(ok=True):
        result = subprocess.run(
            ['node', '--permission', '--allow-fs-read=' + str(root),
             '--allow-fs-write=' + str(root), 'scripts/prerender-catalog.mjs'],
            cwd=root, capture_output=True, timeout=30)
        assert (result.returncode == 0) == ok, result.stderr.decode('utf-8', 'replace')[:500]

    def save():
        for name, path in paths.items():
            path.write_text(json.dumps(data[name], ensure_ascii=False), encoding='utf-8')

    build()
    baseline = snapshot()
    data = {key: read(path) for key, path in paths.items()}
    products = data['catalog']['products']
    sample = next(row for row in products if row.get('published', True))
    sample['name'] = 'Контрольный товар'
    sample['links'] = {'vk': 'https://vk.ru/product-example'}
    home = data['home']
    home['hero']['first'] = 'Проверка <текста> & кавычек'
    home['hero']['mobile'] = '/images/logo.png'
    home['step2']['title'] = 'Новая глава'
    home['gift']['note'] = 'Новая упаковка'
    home['benefits']['title1'] = 'Преимущество'
    home['about']['body'] = 'Наша история'
    c = data['contacts']
    c.update(headerVk='', vk='https://vk.ru/fixture', phone='+7 999 000 00 01',
             email='test@example.org', city='Город')
    data['faq']['items'] = [
        {'question': 'Вопрос 2', 'answer': 'Ответ </script> & текст'},
        {'question': 'Вопрос 1', 'answer': 'Первый'}]
    data['settings'].update(name='Пример', title='Название & тест', logo='/images/logo.png',
                            share='/images/hero-mobile.webp')
    save()
    build()
    changed = snapshot()
    build()
    assert snapshot() == changed
    page = BeautifulSoup(changed[0].decode('utf-8'), 'html.parser')
    store, faq, catalog = [json.loads(t.string) for t in page.select('script[type="application/ld+json"]')]
    assert catalog['itemListElement'][0]['item']['name'] == sample['name']
    assert page.select_one('.hero-title .line-inner').text == home['hero']['first']
    for value in ['Новая глава', 'Новая упаковка', 'Преимущество', 'Наша история']:
        assert value in page.get_text()
    assert page.select_one('.hero-bg source')['type'] == 'image/png'
    assert page.select_one('.header-cta')['href'] == c['vk']
    assert len(page.find_all('a', href=c['vk'])) == 2 and c['vk'] in store['sameAs']
    assert c['email'] == store['email'] and store['telephone'] == '+79990000001'
    assert c['vk'] in changed[2].decode() and c['email'] in changed[2].decode()
    assert [q.text for q in page.select('.faq-question')] == ['Вопрос 2', 'Вопрос 1']
    assert faq['mainEntity'][0]['acceptedAnswer']['text'] == page.select_one('.faq-answer').text
    assert page.title.text == data['settings']['title'] and store['name'] == 'Пример'
    assert page.select_one('meta[property="og:image:type"]')['content'] == 'image/webp'
    assert page.select_one('.header-logo')['src'] == './images/logo.png'
    assert changed[3].count(b'../images/logo.png') == 2
    assert json.loads(changed[4])['name'] == 'Пример'
    assert 'Пример' in changed[1].decode()
    for obj, key, invalid in [(c, 'vk', 'https://example.org/'), (home['hero'], 'desktop', '/admin/index.html'),
                              (data['faq'], 'items', []), (c, 'email', 'bad')]:
        good = obj[key]
        obj[key] = invalid
        save()
        build(ok=False)
        assert snapshot() == changed
        obj[key] = good
    for name, path in paths.items():
        shutil.copyfile(SITE / files[name]['file'], path)
    build()
    assert snapshot() == baseline
    print('OK: 5 CMS sections, HTML, JSON-LD, links, FAQ, CSS, manifest, repeat and restore')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as work:
        test(Path(work))
