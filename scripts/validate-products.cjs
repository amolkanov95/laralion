'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SITE_ROOT = path.resolve(__dirname, '..');
const IMAGE_PATH = /^\/(?:collections|images)\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|webp)$/i;
const HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i;
const { hosts: MARKETPLACES, allowedLink } = require('../js/card-template.js');

function fail(where, message) {
  throw new Error(`products.json: ${where} ${message}`);
}

function object(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(where, 'должен быть объектом.');
  }
}

function text(value, where, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return;
  if (typeof value !== 'string' || value.trim() === '') {
    fail(where, 'должно быть непустой строкой.');
  }
}

function image(value, where, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return;
  text(value, where);
  if (!IMAGE_PATH.test(value) || value.includes('..') || value.includes('//') || /[%\\\x00-\x1f\x7f]/.test(value)) {
    fail(where, 'должно быть локальным PNG, JPG, JPEG или WebP в /collections/ либо /images/.');
  }
  const resolved = path.resolve(SITE_ROOT, value.slice(1));
  if (!resolved.startsWith(SITE_ROOT + path.sep) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()
      || !fs.realpathSync(resolved).startsWith(fs.realpathSync(SITE_ROOT) + path.sep)) {
    fail(where, 'указывает на отсутствующий файл.');
  }
}

function images(value, where, required) {
  if (!required && value === undefined) return;
  if (!Array.isArray(value)) fail(where, 'должно быть списком путей к изображениям.');
  value.forEach((entry, index) => image(entry, `${where}[${index}]`));
}

function marketplaceLink(value, where, allowedHosts) {
  if (value === undefined || value === null || value === '') return;
  text(value, where);
  if (!allowedLink(value, allowedHosts)) {
    fail(where, 'разрешены только HTTPS-ссылки на официальный домен магазина без логина и пароля.');
  }
}

function validateProduct(product, index, slugs) {
  const where = `products[${index}]`;
  object(product, where);

  for (const key of ['slug', 'name', 'price', 'shortDescription', 'fullDescription']) {
    text(product[key], `${where}.${key}`);
  }
  if (!/^[a-z0-9-]+$/.test(product.slug)) {
    fail(`${where}.slug`, 'разрешены строчные латинские буквы, цифры и дефис.');
  }
  if (slugs.has(product.slug)) fail(`${where}.slug`, 'повторяется.');
  slugs.add(product.slug);

  if (!['bedding', 'kitchen', 'fabrics'].includes(product.category)) {
    fail(`${where}.category`, 'допустимы bedding, kitchen или fabrics.');
  }
  text(product.seoAlt, `${where}.seoAlt`, true);
  image(product.mainImage, `${where}.mainImage`);
  if (product.published !== undefined && typeof product.published !== 'boolean') {
    fail(`${where}.published`, 'должно быть логическим значением.');
  }
  if (!Array.isArray(product.colors)) fail(`${where}.colors`, 'должно быть списком.');
  product.colors.forEach((color, colorIndex) => {
    const colorWhere = `${where}.colors[${colorIndex}]`;
    object(color, colorWhere);
    text(color.name, `${colorWhere}.name`);
    if (typeof color.hex !== 'string' || !HEX_COLOR.test(color.hex)) {
      fail(`${colorWhere}.hex`, 'должно быть безопасным CSS hex-цветом.');
    }
    if (color.hex2 !== undefined && color.hex2 !== null && color.hex2 !== '' &&
        (typeof color.hex2 !== 'string' || !HEX_COLOR.test(color.hex2))) {
      fail(`${colorWhere}.hex2`, 'должно быть безопасным CSS hex-цветом.');
    }
    text(color.shortDescription, `${colorWhere}.shortDescription`, true);
    images(color.images, `${colorWhere}.images`, true);
  });
  images(product.images, `${where}.images`, false);
  text(product.sizesLegend, `${where}.sizesLegend`, true);
  if (product.sizes !== undefined) {
    if (!Array.isArray(product.sizes)) fail(`${where}.sizes`, 'должно быть списком.');
    product.sizes.forEach((size, sizeIndex) => {
      const sizeWhere = `${where}.sizes[${sizeIndex}]`;
      object(size, sizeWhere);
      text(size.name, `${sizeWhere}.name`);
      text(size.spec, `${sizeWhere}.spec`, true);
    });
  }

  if (product.links == null) return;
  object(product.links, `${where}.links`);
  for (const [marketplace, hosts] of Object.entries(MARKETPLACES)) {
    marketplaceLink(product.links[marketplace], `${where}.links.${marketplace}`, hosts);
  }
}

module.exports = function validateProducts(products) {
  if (!Array.isArray(products)) fail('products', 'должен быть списком.');
  const slugs = new Set();
  products.forEach((product, index) => validateProduct(product, index, slugs));
  return true;
};
module.exports.image = image;
module.exports.marketplaceLink = marketplaceLink;
module.exports.hosts = MARKETPLACES;
