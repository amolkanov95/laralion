'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const validateProducts = require('./validate-products.cjs');

const siteRoot = path.resolve(__dirname, '..');
const catalog = JSON.parse(fs.readFileSync(path.join(siteRoot, 'products.json'), 'utf8'));

function expectInvalid(label, mutate, pattern) {
  const products = structuredClone(catalog.products);
  mutate(products);
  assert.throws(() => validateProducts(products), pattern, label);
}

assert.equal(validateProducts(catalog.products), true);

assert.throws(() => validateProducts({}), /должен быть списком/);
expectInvalid('duplicate slug', (products) => { products[1].slug = products[0].slug; }, /повторяется/);
expectInvalid('invalid slug', (products) => { products[0].slug = '../item'; }, /строчные латинские/);
expectInvalid('missing name', (products) => { delete products[0].name; }, /name.*непустой строкой/);
expectInvalid('invalid category', (products) => { products[0].category = 'other'; }, /category.*допустимы/);
expectInvalid('published must be boolean', (products) => { products[0].published = 'true'; }, /published.*логическим/);
expectInvalid('unsafe hex', (products) => { products[0].colors[0].hex = 'url(javascript:1)'; }, /безопасным CSS hex/);
expectInvalid('unsafe second hex', (products) => { products[0].colors[0].hex2 = '#fff; background:url(x)'; }, /безопасным CSS hex/);
expectInvalid('path traversal', (products) => { products[0].mainImage = '/collections/../admin/index.html'; }, /локальным PNG/);
expectInvalid('remote image', (products) => { products[0].mainImage = 'https://example.com/image.webp'; }, /локальным PNG/);
expectInvalid('missing local image', (products) => { products[0].mainImage = '/collections/missing.webp'; }, /отсутствующий файл/);
expectInvalid('wrong image collection type', (products) => { products[0].colors[0].images = 'one.webp'; }, /списком путей/);
expectInvalid('javascript marketplace URL', (products) => { products[0].links.vk = 'javascript:alert(1)'; }, /официальный домен/);
expectInvalid('marketplace URL with userinfo', (products) => { products[0].links.ozon = 'https://attacker@ozon.ru/item'; }, /официальный домен/);
expectInvalid('lookalike marketplace host', (products) => { products[0].links.avito = 'https://avito.ru.attacker.example/item'; }, /официальный домен/);

const withValidOptionalLinks = structuredClone(catalog.products);
withValidOptionalLinks[0].links.ozon = 'https://www.ozon.ru/product/example';
withValidOptionalLinks[0].links.avito = 'https://www.avito.ru/example';
withValidOptionalLinks[0].links.vk = 'https://vk.com/example';
assert.equal(validateProducts(withValidOptionalLinks), true);

console.log('OK: текущий каталог, дубликаты, обязательные поля, цвета, локальные файлы и ссылки.');
