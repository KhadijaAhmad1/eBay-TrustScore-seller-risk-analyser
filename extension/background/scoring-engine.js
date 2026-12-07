/**
 * eBay TrustScore — Scoring Engine v2.1
 *
 * A weighted, rules-based score out of 100. Not a trained model.
 *
 * Design principle: only penalise on CONFIRMED signals.
 * If a signal cannot be read from the page, it scores at a neutral value
 * and is marked `confirmed: false`, so missing data never drags a good
 * seller down and never makes a bad seller look good either.
 *
 * Signal weights (sum = 100):
 *   Feedback volume   25
 *   Positive rate     30
 *   Account age       20
 *   Listing quality   15
 *   Delivery record   10
 *
 * Price comparison is NOT scored. It needs eBay sold-listing data
 * (Marketplace Insights / Terapeak), which is not available to an extension
 * without an API key and OAuth. `breakdown.priceAnomaly` is kept as null so
 * the UI can show it as not scored rather than inventing a value.
 *
 * Input (sellerData) fields used:
 *   feedbackCount             number | null   null = not found on page
 *   feedbackPercent           number | null
 *   _feedbackPercentConfirmed boolean
 *   accountAgeDays            number
 *   _accountAgeConfirmed      boolean         true once read from profile page
 *   starRatings               { dispatchTime?, postage?, ... } | null  (1–5)
 *   listingIssues             string[]        'no_returns' | 'overseas_seller' | 'high_quantity'
 *   itemLocation              string
 *   isBusiness                boolean
 */

const WEIGHTS = Object.freeze({
  feedbackVolume: 25,
  feedbackRate: 30,
  accountAge: 20,
  listingQuality: 15,
  deliveryComplaints: 10,
});

const EBAY_AVERAGE_POSITIVE = 98.5;

function computeTrustScore(d) {
  d = d || {};
  const flags = [];
  const breakdown = {};
  const dataConfidence = {};

  // ── 1. FEEDBACK VOLUME (0–25) ─────────────────────────────────────────────
  const hasFeedbackCount = typeof d.feedbackCount === 'number' && d.feedbackCount >= 0;
  let feedbackVolumeScore;

  if (!hasFeedbackCount) {
    feedbackVolumeScore = 12;
    dataConfidence.feedbackVolume = false;
  } else {
    dataConfidence.feedbackVolume = true;
    const n = d.feedbackCount;
    if      (n >= 1000) feedbackVolumeScore = 25;
    else if (n >= 500)  feedbackVolumeScore = 21;
    else if (n >= 100)  feedbackVolumeScore = 16;
    else if (n >= 50)   feedbackVolumeScore = 10;
    else if (n >= 10)   feedbackVolumeScore = 6;
    else {
      feedbackVolumeScore = 2;
      flags.push({
        type: 'warning',
        message: n === 0
          ? 'Seller has no feedback yet'
          : `Only ${n} feedback rating${n === 1 ? '' : 's'}: new or low-volume seller`,
      });
    }
  }
  breakdown.feedbackVolume = {
    score: feedbackVolumeScore, max: WEIGHTS.feedbackVolume,
    label: 'Feedback Volume', confirmed: dataConfidence.feedbackVolume,
  };

  // ── 2. POSITIVE FEEDBACK RATE (0–30) ──────────────────────────────────────
  const pct = d.feedbackPercent;
  const hasFeedbackPct = d._feedbackPercentConfirmed === true && typeof pct === 'number' && pct >= 0 && pct <= 100;
  let feedbackRateScore;

  if (!hasFeedbackPct) {
    feedbackRateScore = 15;
    dataConfidence.feedbackRate = false;
  } else {
    dataConfidence.feedbackRate = true;
    if      (pct >= 99.5) feedbackRateScore = 30;
    else if (pct >= 99.0) feedbackRateScore = 26;
    else if (pct >= 98.0) feedbackRateScore = 20;
    else if (pct >= 95.0) feedbackRateScore = 12;
    else if (pct >= 90.0) feedbackRateScore = 6;
    else                  feedbackRateScore = 0;

    if (pct < 90) {
      flags.push({ type: 'danger', message: `${pct.toFixed(1)}% positive: well below the eBay average of about ${EBAY_AVERAGE_POSITIVE}%` });
    } else if (pct < 95) {
      flags.push({ type: 'warning', message: `${pct.toFixed(1)}% positive: below average` });
    } else if (pct < 98) {
      flags.push({ type: 'warning', message: `${pct.toFixed(1)}% positive: slightly below average` });
    }
  }
  breakdown.feedbackRate = {
    score: feedbackRateScore, max: WEIGHTS.feedbackRate,
    label: 'Positive Rate', confirmed: dataConfidence.feedbackRate,
  };

  // ── 3. ACCOUNT AGE (0–20) ─────────────────────────────────────────────────
  let accountAgeScore;
  const age = d.accountAgeDays;

  if (d._accountAgeConfirmed === true && typeof age === 'number' && age >= 0) {
    dataConfidence.accountAge = true;
    if      (age >= 365 * 5) accountAgeScore = 20;
    else if (age >= 365 * 2) accountAgeScore = 16;
    else if (age >= 365)     accountAgeScore = 12;
    else if (age >= 180)     accountAgeScore = 8;
    else if (age >= 30)      accountAgeScore = 4;
    else                     accountAgeScore = 0;

    if (age < 30) {
      flags.push({ type: 'danger', message: `Account created ${age} day${age === 1 ? '' : 's'} ago: very new seller` });
    } else if (age < 180) {
      flags.push({ type: 'warning', message: 'Seller account is under 6 months old' });
    }
  } else if (hasFeedbackCount && d.feedbackCount < 10) {
    // Age unknown, but very few ratings usually means a new account.
    // Already flagged under feedback volume, so no second flag here.
    dataConfidence.accountAge = false;
    accountAgeScore = 4;
  } else {
    dataConfidence.accountAge = false;
    accountAgeScore = 10;
  }
  breakdown.accountAge = {
    score: accountAgeScore, max: WEIGHTS.accountAge,
    label: 'Account Age', confirmed: dataConfidence.accountAge,
  };

  // ── 4. PRICE — not scored (see header) ────────────────────────────────────
  breakdown.priceAnomaly = null;

  // ── 5. LISTING QUALITY (0–15) ─────────────────────────────────────────────
  let listingScore = WEIGHTS.listingQuality;
  const issues = Array.isArray(d.listingIssues) ? d.listingIssues : [];

  if (issues.includes('no_returns')) {
    listingScore -= 4;
    flags.push({ type: 'warning', message: 'Seller does not accept returns' });
  }
  if (issues.includes('overseas_seller') && d.itemLocation) {
    listingScore -= 3;
    flags.push({ type: 'warning', message: `Item located outside the UK (${d.itemLocation}): longer delivery, harder returns` });
  }
  if (issues.includes('high_quantity')) {
    listingScore -= 2;
    flags.push({ type: 'info', message: 'Large quantity available: may be a bulk or dropship seller' });
  }
  // Registered business sellers owe UK consumer-law protections, which
  // partly offsets listing issues. Bonus cannot exceed the signal maximum.
  if (d.isBusiness) listingScore += 2;
  listingScore = Math.max(0, Math.min(WEIGHTS.listingQuality, listingScore));

  dataConfidence.listingQuality = true;
  breakdown.listingQuality = {
    score: listingScore, max: WEIGHTS.listingQuality,
    label: 'Listing Quality', confirmed: true,
  };

  // ── 6. DELIVERY RECORD (0–10) ─────────────────────────────────────────────
  // Preferred: eBay's detailed seller ratings (DSR) for dispatch time and
  // postage, read from the seller's profile page. Fallback: a rough proxy
  // from the positive-feedback rate, marked as unconfirmed.
  let deliveryScore;
  const sr = d.starRatings || {};
  const dsrValues = ['dispatchTime', 'postage']
    .map(k => sr[k])
    .filter(v => typeof v === 'number' && v >= 1 && v <= 5);

  if (dsrValues.length > 0) {
    dataConfidence.deliveryComplaints = true;
    const avg = dsrValues.reduce((a, b) => a + b, 0) / dsrValues.length;
    if      (avg >= 4.9) deliveryScore = 10;
    else if (avg >= 4.8) deliveryScore = 8;
    else if (avg >= 4.6) deliveryScore = 6;
    else if (avg >= 4.4) deliveryScore = 3;
    else                 deliveryScore = 0;

    if (avg < 4.4) {
      flags.push({ type: 'danger', message: `Low delivery ratings (${avg.toFixed(1)} / 5 for dispatch and postage)` });
    } else if (avg < 4.6) {
      flags.push({ type: 'warning', message: `Below-average delivery ratings (${avg.toFixed(1)} / 5)` });
    }
  } else if (hasFeedbackPct && pct < 98) {
    dataConfidence.deliveryComplaints = false;
    if      (pct < 90) deliveryScore = 2;
    else if (pct < 95) deliveryScore = 5;
    else               deliveryScore = 8;
  } else {
    dataConfidence.deliveryComplaints = false;
    deliveryScore = 8;
  }
  breakdown.deliveryComplaints = {
    score: deliveryScore, max: WEIGHTS.deliveryComplaints,
    label: 'Delivery Record', confirmed: dataConfidence.deliveryComplaints,
  };

  // ── TOTAL ─────────────────────────────────────────────────────────────────
  const totalScore = Math.round(
    feedbackVolumeScore + feedbackRateScore + accountAgeScore + listingScore + deliveryScore
  );

  let riskLevel, riskLabel, riskColor;
  if      (totalScore >= 85) { riskLevel = 'low';      riskLabel = 'Low Risk';       riskColor = '#10b981'; }
  else if (totalScore >= 65) { riskLevel = 'medium';   riskLabel = 'Moderate Risk';  riskColor = '#f59e0b'; }
  else if (totalScore >= 40) { riskLevel = 'high';     riskLabel = 'High Risk';      riskColor = '#ef4444'; }
  else                       { riskLevel = 'critical'; riskLabel = 'Very High Risk'; riskColor = '#dc2626'; }

  // ── DATA CONFIDENCE ───────────────────────────────────────────────────────
  const unconfirmed = Object.entries(dataConfidence).filter(([, v]) => !v).map(([k]) => k);
  const confirmedCount = Object.values(dataConfidence).filter(Boolean).length;

  if (unconfirmed.length >= 3) {
    flags.push({ type: 'info', message: `${unconfirmed.length} signals could not be read and were scored as neutral` });
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const dangerCount  = flags.filter(f => f.type === 'danger').length;
  const warningCount = flags.filter(f => f.type === 'warning').length;
  const concerns = dangerCount + warningCount;
  let summary;

  if (riskLevel === 'low') {
    summary = 'This seller has a strong track record'
      + (hasFeedbackCount && hasFeedbackPct
          ? ` with ${d.feedbackCount.toLocaleString('en-GB')} ratings at ${pct.toFixed(1)}% positive`
          : '')
      + (concerns === 0 ? '. No significant risk signals detected.' : `. ${concerns} minor concern${concerns === 1 ? '' : 's'} noted below.`);
  } else if (riskLevel === 'medium') {
    summary = concerns > 0
      ? `Proceed with caution. ${concerns} concern${concerns === 1 ? '' : 's'} detected. Review the flags before buying.`
      : 'Proceed with caution. The seller does not score strongly on the signals available.';
  } else {
    summary = dangerCount > 0
      ? `${dangerCount} high-risk signal${dangerCount === 1 ? '' : 's'} detected. Consider other sellers before buying.`
      : `Several weak signals add up to a ${riskLabel.toLowerCase()} score. Consider other sellers before buying.`;
  }

  if (confirmedCount <= 2) {
    summary += ' Limited data could be read from this page, so treat the score as provisional.';
  }

  return {
    score: totalScore,
    riskLevel,
    riskLabel,
    riskColor,
    summary,
    flags,
    breakdown,
    dataConfidence,
    meta: { analysedAt: new Date().toISOString(), version: '2.1.0' },
  };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { computeTrustScore, WEIGHTS };
}
