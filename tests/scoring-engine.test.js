// Run with: npm test   (or: node --test)
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeTrustScore, WEIGHTS } = require('../extension/background/scoring-engine.js');

const trusted = {
  feedbackCount: 4200,
  feedbackPercent: 99.8,
  _feedbackPercentConfirmed: true,
  accountAgeDays: 365 * 8,
  _accountAgeConfirmed: true,
  starRatings: { dispatchTime: 5.0, postage: 4.9 },
  listingIssues: [],
};

test('weights add up to 100', () => {
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 100);
});

test('a strong, fully confirmed seller scores 100 and low risk', () => {
  const r = computeTrustScore(trusted);
  assert.equal(r.score, 100);
  assert.equal(r.riskLevel, 'low');
  assert.equal(r.flags.length, 0);
});

test('breakdown maxima match the declared weights', () => {
  const r = computeTrustScore(trusted);
  for (const [k, w] of Object.entries(WEIGHTS)) assert.equal(r.breakdown[k].max, w, k);
  assert.equal(r.breakdown.priceAnomaly, null);
});

test('score never leaves 0–100 and every signal stays within its max', () => {
  const samples = [
    {},
    trusted,
    { feedbackCount: 0, feedbackPercent: 50, _feedbackPercentConfirmed: true, accountAgeDays: 0, _accountAgeConfirmed: true,
      starRatings: { dispatchTime: 1, postage: 1 }, listingIssues: ['no_returns', 'overseas_seller', 'high_quantity'], itemLocation: 'Shenzhen, China' },
    { ...trusted, isBusiness: true },
  ];
  for (const s of samples) {
    const r = computeTrustScore(s);
    assert.ok(r.score >= 0 && r.score <= 100, `score ${r.score}`);
    for (const v of Object.values(r.breakdown)) {
      if (v) assert.ok(v.score >= 0 && v.score <= v.max, `${v.label} ${v.score}/${v.max}`);
    }
  }
});

test('business sellers are not penalised (regression: old cap set them to 10/15)', () => {
  const plain = computeTrustScore(trusted);
  const biz = computeTrustScore({ ...trusted, isBusiness: true });
  assert.equal(biz.breakdown.listingQuality.score, 15);
  assert.ok(biz.score >= plain.score);
});

test('a real 99.0% positive rate is treated as confirmed data', () => {
  const r = computeTrustScore({ ...trusted, feedbackPercent: 99.0 });
  assert.equal(r.breakdown.feedbackRate.confirmed, true);
  assert.equal(r.breakdown.feedbackRate.score, 26);
});

test('missing data scores neutral, not zero, and is marked unconfirmed', () => {
  const r = computeTrustScore({ feedbackCount: null, feedbackPercent: null, listingIssues: [] });
  assert.equal(r.breakdown.feedbackVolume.confirmed, false);
  assert.equal(r.breakdown.feedbackRate.confirmed, false);
  assert.equal(r.breakdown.accountAge.confirmed, false);
  assert.ok(r.breakdown.feedbackVolume.score > 0);
  assert.ok(r.flags.every(f => f.type !== 'danger'));
  assert.match(r.summary, /provisional/);
});

test('a seller with zero feedback is confirmed and flagged', () => {
  const r = computeTrustScore({ feedbackCount: 0, listingIssues: [] });
  assert.equal(r.breakdown.feedbackVolume.confirmed, true);
  assert.ok(r.flags.some(f => /no feedback/.test(f.message)));
});

test('low feedback is flagged once, not twice', () => {
  const r = computeTrustScore({ feedbackCount: 4, feedbackPercent: 100, _feedbackPercentConfirmed: true, listingIssues: [] });
  assert.equal(r.flags.filter(f => /feedback rating|new/.test(f.message)).length, 1);
});

test('a scam-like profile scores very high risk with danger flags', () => {
  const r = computeTrustScore({
    feedbackCount: 2, feedbackPercent: 80, _feedbackPercentConfirmed: true,
    accountAgeDays: 9, _accountAgeConfirmed: true,
    starRatings: { dispatchTime: 3.9, postage: 4.0 },
    listingIssues: ['no_returns', 'overseas_seller'], itemLocation: 'Lagos, Nigeria',
  });
  assert.equal(r.riskLevel, 'critical');
  assert.ok(r.flags.filter(f => f.type === 'danger').length >= 3);
});

test('delivery score uses detailed seller ratings when available', () => {
  const good = computeTrustScore({ ...trusted, starRatings: { dispatchTime: 5, postage: 5 } });
  const poor = computeTrustScore({ ...trusted, starRatings: { dispatchTime: 4.3, postage: 4.2 } });
  assert.equal(good.breakdown.deliveryComplaints.score, 10);
  assert.equal(poor.breakdown.deliveryComplaints.score, 0);
  assert.equal(poor.breakdown.deliveryComplaints.confirmed, true);
});

test('delivery falls back to an unconfirmed proxy without ratings', () => {
  const r = computeTrustScore({ ...trusted, starRatings: null, feedbackPercent: 93 });
  assert.equal(r.breakdown.deliveryComplaints.confirmed, false);
  assert.equal(r.breakdown.deliveryComplaints.score, 5);
});

test('high-risk summary never says "0 high-risk signals"', () => {
  const r = computeTrustScore({
    feedbackCount: 60, feedbackPercent: 96, _feedbackPercentConfirmed: true,
    accountAgeDays: 200, _accountAgeConfirmed: true,
    starRatings: { dispatchTime: 4.5, postage: 4.5 }, listingIssues: ['no_returns', 'high_quantity'],
  });
  assert.doesNotMatch(r.summary, /^0 /);
});

test('overseas flag needs an actual location string', () => {
  const r = computeTrustScore({ ...trusted, listingIssues: ['overseas_seller'] });
  assert.equal(r.breakdown.listingQuality.score, 15);
});
