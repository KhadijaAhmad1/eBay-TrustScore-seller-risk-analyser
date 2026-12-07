/**
 * eBay TrustScore — item location classifier
 *
 * classifyLocation('Stoke-on-Trent, United Kingdom') → 'uk'
 * classifyLocation('Shenzhen, China')                → 'overseas'
 * classifyLocation('Stoke-on-Trent')                 → 'unknown'
 *
 * Only returns 'overseas' when a part of the location exactly names a
 * country other than the UK. A town or county on its own is 'unknown',
 * so it is never penalised (confirmed signals only).
 */
(function (root) {
  'use strict';

  const UK_PATTERN = /\b(united kingdom|great britain|england|scotland|wales|northern ireland|uk|gb)\b/i;

  // Short or informal names eBay and sellers commonly use.
  const EXTRA_COUNTRY_NAMES = [
    'usa', 'us', 'united states of america', 'hong kong', 'macau', 'macao',
    'south korea', 'korea', 'russia', 'taiwan', 'czech republic', 'uae',
    'vietnam', 'turkey', 'the netherlands', 'holland',
  ];

  let countryNames = null;

  function buildCountryNames() {
    const names = new Set(EXTRA_COUNTRY_NAMES);
    try {
      const dn = new Intl.DisplayNames(['en'], { type: 'region' });
      const A = 65;
      for (let i = 0; i < 26; i++) {
        for (let j = 0; j < 26; j++) {
          const code = String.fromCharCode(A + i) + String.fromCharCode(A + j);
          let name;
          try { name = dn.of(code); } catch (e) { continue; }
          if (name && name !== code && !/unknown/i.test(name)) names.add(name.toLowerCase());
        }
      }
    } catch (e) { /* Intl.DisplayNames unavailable: fall back to the extra list */ }
    ['united kingdom', 'uk', 'gb', 'great britain'].forEach(n => names.delete(n));
    return names;
  }

  function classifyLocation(text) {
    if (!text || typeof text !== 'string') return 'unknown';
    const clean = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (clean.length < 2) return 'unknown';
    if (UK_PATTERN.test(clean)) return 'uk';

    if (!countryNames) countryNames = buildCountryNames();
    const parts = clean.split(',').map(p => p.trim().replace(/[.]+$/, '')).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      if (countryNames.has(parts[i])) return 'overseas';
    }
    return 'unknown';
  }

  root.TrustScoreLocation = { classifyLocation };
  if (typeof module !== 'undefined' && module.exports) module.exports = { classifyLocation };
})(typeof globalThis !== 'undefined' ? globalThis : this);
