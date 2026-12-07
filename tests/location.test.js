const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyLocation } = require('../extension/content/location.js');

test('UK locations', () => {
  for (const s of ['Stoke-on-Trent, United Kingdom', 'Leeds, UK', 'Cardiff, Wales', 'Glasgow, Scotland', 'Belfast, Northern Ireland', 'London, GB']) {
    assert.equal(classifyLocation(s), 'uk', s);
  }
});

test('overseas locations', () => {
  for (const s of ['Shenzhen, China', 'Kyiv, Ukraine', 'Berlin, Germany', 'New York, United States', 'Kowloon, Hong Kong', 'Dublin, Ireland', 'Austin, Texas, USA']) {
    assert.equal(classifyLocation(s), 'overseas', s);
  }
});

test('regression: Ukraine is not read as UK', () => {
  assert.equal(classifyLocation('kyiv, ukraine'), 'overseas');
});

test('a UK town without a country is unknown, not overseas', () => {
  for (const s of ['Stoke-on-Trent', 'Newcastle-under-Lyme, Staffordshire', 'Hanley', '']) {
    assert.equal(classifyLocation(s), 'unknown', s);
  }
});
