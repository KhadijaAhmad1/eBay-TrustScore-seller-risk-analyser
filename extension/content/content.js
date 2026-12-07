/**
 * eBay TrustScore — Content Script v5
 *
 * Flow:
 *   1. Scrape the listing page: feedback count and %, seller username,
 *      location, returns, quantity, business-seller status.
 *   2. Send ANALYSE_LISTING to the service worker. It scores the listing,
 *      stores the report for this tab and starts profile enrichment.
 *   3. Show the preliminary overlay. When the service worker has read the
 *      seller's profile page (account age, detailed seller ratings) it
 *      sends UPDATE_OVERLAY and the overlay is redrawn.
 *
 * Principle: only penalise on CONFIRMED signals; neutral defaults otherwise.
 * Depends on content/location.js (loaded first, see manifest).
 */

(function () {
  'use strict';

  // Guard against double injection (manifest + programmatic injection).
  if (window.__trustScoreLoaded) return;
  window.__trustScoreLoaded = true;

  const LOG = '[TrustScore]';
  const REPO_URL = 'https://github.com/KhadijaAhmad1/eBay-TrustScore-seller-risk-analyser';

  // ── UTILITIES ─────────────────────────────────────────────────────────────

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function searchText(regex, root) {
    const walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const m = node.textContent.match(regex);
      if (m) return m;
    }
    return null;
  }

  function trySelectors(selectors, root) {
    for (const sel of selectors) {
      try {
        const el = (root || document).querySelector(sel);
        if (el && el.textContent.trim()) return el;
      } catch (e) { /* invalid selector on this page version */ }
    }
    return null;
  }

  function getItemId(url) {
    const m = String(url || location.href).match(/\/itm\/(?:[^/?#]+\/)?(\d{9,})/);
    return m ? m[1] : null;
  }

  function isListingPage() {
    return /\/itm\//.test(location.pathname);
  }

  // ── SCRAPE LISTING PAGE ───────────────────────────────────────────────────

  function scrapeListingPage() {
    const data = { listingIssues: [] };
    const sellerCard = document.querySelector('[data-testid="x-sellercard-atf"]');
    const aboutEls = document.querySelectorAll('[data-testid="x-sellercard-atf__about-seller"]');

    // Feedback count, e.g. "(299)". One digit is valid: "(5)" is exactly
    // the low-volume case we most need to catch.
    let feedbackCount = null;
    const countSources = [...aboutEls];
    if (sellerCard) countSources.push(sellerCard);
    for (const el of countSources) {
      const m = el.textContent.match(/\((\d[\d,]*)\)/);
      if (m) { feedbackCount = parseInt(m[1].replace(/,/g, ''), 10); break; }
    }
    if (feedbackCount === null) {
      for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const j = JSON.parse(s.textContent);
          const rc = j?.seller?.ratingCount ?? j?.aggregateRating?.ratingCount;
          if (rc != null) { feedbackCount = parseInt(rc, 10); break; }
        } catch (e) { /* not JSON we understand */ }
      }
    }
    data.feedbackCount = Number.isFinite(feedbackCount) ? feedbackCount : null;

    // Feedback %, e.g. "98.4% positive"
    let feedbackPercent = null;
    for (const el of document.querySelectorAll('[data-testid="x-sellercard-atf__data-item"]')) {
      const m = el.textContent.match(/(\d{1,3}(?:\.\d+)?)%\s*positive/i);
      if (m) { feedbackPercent = parseFloat(m[1]); break; }
    }
    if (feedbackPercent === null) {
      const m = searchText(/(\d{1,3}(?:\.\d+)?)%\s*positive/i, sellerCard || undefined);
      if (m) feedbackPercent = parseFloat(m[1]);
    }
    if (feedbackPercent !== null && (feedbackPercent < 0 || feedbackPercent > 100)) feedbackPercent = null;
    data.feedbackPercent = feedbackPercent;
    data._feedbackPercentConfirmed = feedbackPercent !== null;

    // Seller username, from links in the seller card
    let sellerUsername = null;
    const linkSel = '[data-testid="x-sellercard-atf"] a, [data-testid="x-sellercard-atf__about-seller"] a';
    for (const link of document.querySelectorAll(linkSel)) {
      const m = (link.href || '').match(/\/(?:usr|str|sch)\/([^/?&#]+)/);
      if (m && m[1].length > 1 && !/^(ebay|i)$/i.test(m[1])) { sellerUsername = decodeURIComponent(m[1]); break; }
    }
    if (!sellerUsername) {
      for (const link of document.querySelectorAll('a[href*="/sch/"][href*="/m.html"]')) {
        const m = link.href.match(/\/sch\/([^/?&#]+)\/m\.html/);
        if (m) { sellerUsername = decodeURIComponent(m[1]); break; }
      }
    }
    data.sellerUsername = sellerUsername;

    // Title and price (shown in the popup; price is not scored)
    const titleEl = trySelectors(['.x-item-title__mainTitle .ux-textspans--BOLD', '.x-item-title__mainTitle .ux-textspans', '.x-item-title__mainTitle', 'h1']);
    data.title = titleEl ? titleEl.textContent.trim().slice(0, 120) : 'eBay listing';

    const priceEl = trySelectors(['.x-price-primary .ux-textspans--BOLD', '.x-price-primary .ux-textspans', '[data-testid="x-price-primary"] span', '[itemprop="price"]', '#prcIsum']);
    if (priceEl) {
      const m = (priceEl.getAttribute('content') || priceEl.textContent).replace(/,/g, '').match(/\d+(?:\.\d+)?/);
      data.currentPrice = m ? parseFloat(m[0]) : null;
    }

    // Returns
    const bodyText = (document.body.innerText || '').toLowerCase();
    if (['no returns', 'seller does not accept returns', 'no return accepted'].some(t => bodyText.includes(t))) {
      data.listingIssues.push('no_returns');
    }

    // Item location (only flagged when a non-UK country is named)
    const locEl = trySelectors(['[data-testid="ux-labels-values--itemLocation"] .ux-textspans', '[data-testid="ux-labels-values--item-location"] span', '.ux-labels-values--itemLocation .ux-textspans--SECONDARY', '.ux-labels-values--item-location .ux-textspans']);
    let locText = locEl?.textContent?.trim() || '';
    if (!locText) {
      const m = searchText(/(?:item\s+)?located\s+in\s*:?\s*([A-Za-z][A-Za-z .,'-]{2,60})/i) ||
                searchText(/item\s+location\s*:?\s*([A-Za-z][A-Za-z .,'-]{2,60})/i);
      if (m) locText = m[1].trim();
    }
    if (locText) {
      data.itemLocation = locText.slice(0, 60);
      const where = globalThis.TrustScoreLocation?.classifyLocation(locText) || 'unknown';
      if (where === 'overseas') data.listingIssues.push('overseas_seller');
    }

    // Quantity
    const qtyM = searchText(/(\d[\d,]*)\s+available/i);
    if (qtyM && parseInt(qtyM[1].replace(/,/g, ''), 10) > 50) data.listingIssues.push('high_quantity');

    // Business seller
    data.isBusiness = [...aboutEls].some(el => /business/i.test(el.textContent))
      || bodyText.includes('registered as a business seller');

    // Filled in later from the seller's profile page
    data._accountAgeConfirmed = false;
    data.accountAgeDays = null;
    data.memberSinceText = null;
    data.starRatings = null;

    console.log(LOG, 'Listing scraped:', {
      feedbackCount: data.feedbackCount,
      feedbackPercent: data.feedbackPercent,
      sellerUsername: data.sellerUsername,
      itemLocation: data.itemLocation,
      isBusiness: data.isBusiness,
      listingIssues: data.listingIssues,
    });

    return data;
  }

  // ── OVERLAY ───────────────────────────────────────────────────────────────

  const BREAKDOWN_LABELS = {
    feedbackVolume:     'Seller Ratings',
    feedbackRate:       'Positive Rate',
    accountAge:         'Account Age',
    listingQuality:     'Listing Quality',
    deliveryComplaints: 'Delivery Record',
  };

  function buildOverlayHTML(report, d) {
    const { score, riskLevel, riskLabel, riskColor, summary, flags, breakdown } = report;

    const breakdownHTML = Object.entries(breakdown).map(([key, val]) => {
      if (!val) return '';
      const pct = Math.round((val.score / val.max) * 100);
      const color = pct >= 75 ? '#10b981' : pct >= 50 ? '#f59e0b' : '#ef4444';
      const est = val.confirmed === false
        ? ' <span class="ts-est" title="Estimated: this data could not be read, so a neutral score is used">~</span>'
        : '';
      return `<div class="ts-bar-row">
        <span class="ts-bar-label">${escapeHtml(BREAKDOWN_LABELS[key] || val.label || key)}${est}</span>
        <div class="ts-bar-track"><div class="ts-bar-fill" style="width:${pct}%;background:${color}"></div></div>
        <span class="ts-bar-pts">${val.score}/${val.max}</span>
      </div>`;
    }).join('');

    const flagsHTML = flags.map(f =>
      `<div class="ts-flag ts-flag--${escapeHtml(f.type)}">
        <span class="ts-flag-icon">${f.type === 'danger' ? '⚠' : f.type === 'warning' ? '●' : 'ℹ'}</span>
        <span>${escapeHtml(f.message)}</span>
      </div>`
    ).join('');

    const fcStr = d.feedbackCount != null ? `${d.feedbackCount.toLocaleString('en-GB')} seller ratings` : 'Ratings not found';
    const fpStr = d._feedbackPercentConfirmed ? `${d.feedbackPercent.toFixed(1)}% positive` : '—';
    const ageStr = d._accountAgeConfirmed && d.memberSinceText
      ? `Member since ${d.memberSinceText}`
      : d._accountAgeConfirmed
        ? `${Math.round(d.accountAgeDays / 365)}yr account`
        : d.sellerUsername && !d._profileChecked ? 'Checking seller profile…' : 'Account age unknown';

    const sr = d.starRatings;
    const starLabels = { itemAsDescribed: 'Accurate description', communication: 'Communication', dispatchTime: 'Postage speed', postage: 'Postage cost' };
    const starHTML = sr && Object.keys(sr).length > 0 ? `
      <div class="ts-stars">
        <div class="ts-stars-title">Detailed seller ratings</div>
        ${Object.entries(starLabels).filter(([k]) => typeof sr[k] === 'number').map(([k, label]) => `
          <div class="ts-star-row">
            <span class="ts-star-label">${label}</span>
            <span class="ts-star-val" style="color:${sr[k] >= 4.8 ? '#10b981' : sr[k] >= 4.5 ? '#f59e0b' : '#ef4444'}">${sr[k].toFixed(1)} ★</span>
          </div>`).join('')}
      </div>` : '';

    const dangerCount = flags.filter(f => f.type === 'danger').length;
    const warnCount   = flags.filter(f => f.type === 'warning').length;
    const safeColor = /^#[0-9a-f]{3,8}$/i.test(riskColor) ? riskColor : '#6b7280';

    return `
      <div class="ts-card ts-risk--${escapeHtml(riskLevel)}">
        <div class="ts-header">
          <div class="ts-brand"><span class="ts-logo">🛡</span><span class="ts-title">TrustScore</span></div>
          <div class="ts-score-badge" style="background:${safeColor}">
            <span class="ts-score-num">${Number(score) || 0}</span><span class="ts-score-100">/100</span>
          </div>
        </div>

        <div class="ts-data-line">${escapeHtml(fcStr)} · ${escapeHtml(fpStr)} · ${escapeHtml(ageStr)}</div>

        <div class="ts-risk-bar"><div class="ts-risk-fill" style="width:${Number(score) || 0}%;background:${safeColor}"></div></div>

        <div class="ts-risk-label" style="color:${safeColor}">
          ${riskLevel === 'low' ? '✓' : riskLevel === 'medium' ? '⚡' : '⚠'} ${escapeHtml(riskLabel)}
          ${dangerCount > 0 ? `<span class="ts-badge ts-badge--danger">${dangerCount} critical</span>` : ''}
          ${warnCount   > 0 ? `<span class="ts-badge ts-badge--warn">${warnCount} warning${warnCount === 1 ? '' : 's'}</span>` : ''}
        </div>

        <p class="ts-summary">${escapeHtml(summary)}</p>
        <div class="ts-breakdown">${breakdownHTML}</div>
        <div class="ts-note">Price is not scored yet: it needs eBay sold-price data.</div>
        ${starHTML}

        ${flags.length > 0 ? `<button type="button" class="ts-toggle">▼ Show details</button><div class="ts-flags">${flagsHTML}</div>` : ''}

        <div class="ts-footer">eBay TrustScore · <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">Open source</a></div>
      </div>`;
  }

  function injectOverlay(report, sellerData) {
    const existing = document.getElementById('ebay-trustscore-overlay');
    const wasOpen = existing?.querySelector('.ts-flags.ts-open') != null;
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'ebay-trustscore-overlay';
    overlay.innerHTML = buildOverlayHTML(report, sellerData);

    const insertTargets = ['.x-bin-price', '.x-price-primary', '[data-testid="x-price-primary"]', '#prcIsum', '#right-content', '#RightSummaryPanel'];
    let inserted = false;
    for (const sel of insertTargets) {
      const target = document.querySelector(sel);
      if (target?.parentNode) { target.parentNode.insertBefore(overlay, target.nextSibling); inserted = true; break; }
    }
    if (!inserted) (document.querySelector('main, #mainContent') || document.body).prepend(overlay);

    requestAnimationFrame(() => overlay.classList.add('ts-visible'));

    const toggle = overlay.querySelector('.ts-toggle');
    const panel = overlay.querySelector('.ts-flags');
    if (toggle && panel) {
      const setOpen = open => {
        panel.classList.toggle('ts-open', open);
        toggle.textContent = open ? '▲ Hide details' : '▼ Show details';
        toggle.setAttribute('aria-expanded', String(open));
      };
      setOpen(wasOpen);
      toggle.addEventListener('click', () => setOpen(!panel.classList.contains('ts-open')));
    }
  }

  // ── MAIN ──────────────────────────────────────────────────────────────────

  let currentItemId = null;
  let runToken = 0;

  async function init() {
    if (!isListingPage()) return;
    const token = ++runToken;
    const itemId = getItemId();

    // Give eBay's client-side rendering time to fill in the seller card.
    await new Promise(r => setTimeout(r, 1500));
    if (token !== runToken) return; // a newer navigation superseded this run

    currentItemId = itemId;
    const sellerData = scrapeListingPage();

    chrome.runtime.sendMessage(
      { type: 'ANALYSE_LISTING', data: sellerData, itemId, url: location.href },
      (response) => {
        if (chrome.runtime.lastError) {
          console.warn(LOG, 'Could not reach the service worker:', chrome.runtime.lastError.message);
          return;
        }
        if (token !== runToken) return;
        if (response?.success) injectOverlay(response.report, sellerData);
      }
    );
  }

  // Enriched report pushed back from the service worker
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== 'UPDATE_OVERLAY') return;
    if (message.itemId && message.itemId !== currentItemId) return; // user has moved on
    console.log(LOG, 'Profile enrichment received:', {
      score: message.report.score,
      memberSince: message.sellerData?.memberSinceText,
      starRatings: message.sellerData?.starRatings,
    });
    injectOverlay(message.report, message.sellerData);
  });

  init();

  // eBay sometimes changes listing without a full page load.
  let lastUrl = location.href;
  let navTimer = null;
  new MutationObserver(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    clearTimeout(navTimer);
    navTimer = setTimeout(() => {
      if (getItemId() !== currentItemId) init();
    }, 1000);
  }).observe(document, { subtree: true, childList: true });
})();
