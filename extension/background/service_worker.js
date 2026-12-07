/**
 * eBay TrustScore — Background Service Worker v4
 *
 * Flow:
 *  1. Content script scrapes a listing → ANALYSE_LISTING.
 *  2. SW scores it, stores the report for that tab, sets the toolbar badge
 *     to the score, and replies so the overlay appears straight away.
 *  3. SW enriches the report from the seller's profile page (account age,
 *     detailed seller ratings):
 *       - from a 24-hour cache if this seller was looked up recently, or
 *       - by opening the profile in a background tab, reading it once it
 *         has loaded, then closing it. eBay renders profiles client-side,
 *         so a plain fetch() returns an empty shell.
 *  4. SW re-scores, stores the enriched report and sends UPDATE_OVERLAY.
 *
 * Service workers can be stopped at any time, so state that must survive
 * between events lives in chrome.storage.session, not in variables.
 */

importScripts('scoring-engine.js');

const LOG = '[TrustScore SW]';
const PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PROFILE_RENDER_WAIT_MS = 2000;
const PROFILE_TAB_TIMEOUT_MS = 20000;

const reportKey  = tabId => `report:${tabId}`;
const pendingKey = tabId => `pending:${tabId}`;

// ── STORAGE HELPERS ─────────────────────────────────────────────────────────

async function sessionGet(key) {
  const res = await chrome.storage.session.get(key);
  return res[key];
}

async function getCachedProfile(username) {
  const { profileCache = {} } = await chrome.storage.local.get('profileCache');
  const hit = profileCache[username.toLowerCase()];
  return hit && Date.now() - hit.ts < PROFILE_CACHE_TTL_MS ? hit.data : null;
}

async function cacheProfile(username, data) {
  const { profileCache = {} } = await chrome.storage.local.get('profileCache');
  const now = Date.now();
  for (const [k, v] of Object.entries(profileCache)) {
    if (now - v.ts >= PROFILE_CACHE_TTL_MS) delete profileCache[k];
  }
  profileCache[username.toLowerCase()] = { ts: now, data };
  await chrome.storage.local.set({ profileCache });
}

// ── BADGE ───────────────────────────────────────────────────────────────────

function setBadge(tabId, report) {
  if (tabId == null) return;
  chrome.action.setBadgeText({ text: report ? String(report.score) : '…', tabId }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: report?.riskColor || '#6b7280', tabId }).catch(() => {});
}

// ── REPORTS ─────────────────────────────────────────────────────────────────

async function storeReport(tabId, report, sellerData, itemId, url) {
  if (tabId == null) return;
  await chrome.storage.session.set({
    [reportKey(tabId)]: { ...report, sellerData, itemId, url },
  });
  setBadge(tabId, report);
}

function mergeProfile(sellerData, profile) {
  const merged = { ...sellerData, _profileChecked: true };
  if (profile?.accountAgeDays != null) {
    merged.accountAgeDays = profile.accountAgeDays;
    merged._accountAgeConfirmed = true;
    merged.memberSinceText = profile.memberSinceText;
  }
  if (profile?.starRatings && Object.keys(profile.starRatings).length > 0) {
    merged.starRatings = profile.starRatings;
  }
  return merged;
}

async function publishEnriched(listingTabId, sellerData, profile, itemId, url) {
  const enriched = mergeProfile(sellerData, profile);
  const report = computeTrustScore(enriched);
  await storeReport(listingTabId, report, enriched, itemId, url);
  chrome.tabs.sendMessage(listingTabId, { type: 'UPDATE_OVERLAY', report, sellerData: enriched, itemId })
    .catch(() => console.log(LOG, 'Listing tab is gone or has navigated away'));
}

// ── PROFILE ENRICHMENT ──────────────────────────────────────────────────────

async function enrichFromProfile(listingTabId, sellerData, itemId, url) {
  const username = sellerData.sellerUsername;
  if (!username) return;

  const cached = await getCachedProfile(username);
  if (cached) {
    console.log(LOG, 'Profile cache hit:', username);
    await publishEnriched(listingTabId, sellerData, cached, itemId, url);
    return;
  }

  // Look the profile up on the same eBay site as the listing.
  let origin = 'https://www.ebay.co.uk';
  try {
    const u = new URL(url);
    if (/^www\.ebay\.(co\.uk|com)$/.test(u.hostname)) origin = u.origin;
  } catch (e) { /* keep default */ }
  const profileUrl = `${origin}/usr/${encodeURIComponent(username)}`;

  let profileTab;
  try {
    profileTab = await chrome.tabs.create({ url: profileUrl, active: false });
  } catch (err) {
    console.warn(LOG, 'Could not open profile tab:', err.message);
    return;
  }
  await chrome.storage.session.set({
    [pendingKey(profileTab.id)]: { listingTabId, sellerData, itemId, url, username, openedAt: Date.now() },
  });
  console.log(LOG, 'Profile tab opened:', profileTab.id, profileUrl);

  // Best-effort safety net: never leave a profile tab open.
  setTimeout(async () => {
    const stale = await sessionGet(pendingKey(profileTab.id));
    if (stale) {
      await chrome.storage.session.remove(pendingKey(profileTab.id));
      chrome.tabs.remove(profileTab.id).catch(() => {});
      await publishEnriched(stale.listingTabId, stale.sellerData, null, stale.itemId, stale.url);
    }
  }, PROFILE_TAB_TIMEOUT_MS);
}

const scrapesInFlight = new Set();

async function handleProfileTabLoaded(tabId) {
  if (scrapesInFlight.has(tabId)) return;
  const pending = await sessionGet(pendingKey(tabId));
  if (!pending) return;
  scrapesInFlight.add(tabId);

  await new Promise(r => setTimeout(r, PROFILE_RENDER_WAIT_MS));

  let profile = null;
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: scrapeProfileDOM });
    profile = results?.[0]?.result || null;
  } catch (err) {
    console.warn(LOG, 'Profile scrape failed:', err.message);
  } finally {
    await chrome.storage.session.remove(pendingKey(tabId));
    chrome.tabs.remove(tabId).catch(() => {});
    scrapesInFlight.delete(tabId);
  }

  if (!profile) {
    // Tell the overlay to stop waiting; the preliminary score stands.
    await publishEnriched(pending.listingTabId, pending.sellerData, null, pending.itemId, pending.url);
    return;
  }
  console.log(LOG, 'Profile scraped:', {
    memberSince: profile.memberSinceText,
    accountAgeDays: profile.accountAgeDays,
    stars: profile.starRatings,
    debug: profile.debug,
  });
  delete profile.debug;

  if (profile.accountAgeDays != null || Object.keys(profile.starRatings || {}).length > 0) {
    await cacheProfile(pending.username, profile);
  }
  await publishEnriched(pending.listingTabId, pending.sellerData, profile, pending.itemId, pending.url);
}

// ── MESSAGE ROUTER ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'ANALYSE_LISTING') {
    const tabId = sender.tab?.id;
    const report = computeTrustScore(message.data);
    sendResponse({ success: true, report });

    storeReport(tabId, report, message.data, message.itemId, message.url)
      .then(() => tabId != null && enrichFromProfile(tabId, message.data, message.itemId, message.url))
      .catch(err => console.warn(LOG, 'Analyse failed:', err));
    return false;
  }

  if (message?.type === 'GET_REPORT') {
    sessionGet(reportKey(message.tabId))
      .then(report => sendResponse({ report: report || null }))
      .catch(() => sendResponse({ report: null }));
    return true; // async response
  }

  return false;
});

// ── TAB LIFECYCLE ───────────────────────────────────────────────────────────

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && tab.url && /\/\/www\.ebay\.(co\.uk|com)\/itm\//.test(tab.url)) {
    setBadge(tabId, null);
  }
  if (changeInfo.status === 'complete') {
    handleProfileTabLoaded(tabId).catch(err => console.warn(LOG, err));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove([reportKey(tabId), pendingKey(tabId)]).catch(() => {});
});

// ── PROFILE PAGE SCRAPER (runs inside the profile tab) ──────────────────────
// Must be self-contained: it is serialised and injected by executeScript.

function scrapeProfileDOM() {
  const result = { accountAgeDays: null, memberSinceText: null, starRatings: {}, debug: {} };

  try {
    const bodyText = document.body?.innerText || '';
    result.debug.bodyLength = bodyText.length;
    result.debug.pageTitle = document.title;

    // ── Member since ──
    const patterns = [
      /member\s+since[:\s]+(\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{4})/i, // 14 Jan 2018
      /member\s+since[:\s]+([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/i,    // January 14, 2018
      /member\s+since[:\s]+(\d{4}-\d{2}-\d{2})/i,                    // 2018-01-14
      /member\s+since[:\s]+([A-Za-z]{3,9}\s+\d{4})/i,                // January 2018
      /member\s+since[:\s]+(\d{4})\b/i,                              // 2018
      /joined[:\s]+([A-Za-z]{3,9}\s+\d{4})/i,                        // Joined Jan 2018
    ];

    let memberRaw = null;
    for (const p of patterns) {
      const m = bodyText.match(p);
      if (m) { memberRaw = m[1].trim(); break; }
    }
    result.debug.memberSinceRaw = memberRaw;

    if (memberRaw) {
      result.memberSinceText = memberRaw;
      let parsed = new Date(memberRaw);
      if (isNaN(parsed.getTime()) && /^[A-Za-z]{3,9}\s+\d{4}$/.test(memberRaw)) {
        parsed = new Date(`1 ${memberRaw}`);
      }
      const now = Date.now();
      if (!isNaN(parsed.getTime()) && parsed.getFullYear() > 1994 && parsed.getTime() <= now) {
        result.accountAgeDays = Math.floor((now - parsed.getTime()) / 86400000);
      } else {
        const ym = memberRaw.match(/(\d{4})/);
        const yr = ym ? parseInt(ym[1], 10) : NaN;
        if (yr > 1994 && yr <= new Date().getFullYear()) {
          // Year only: assume mid-year, and never in the future.
          const mid = Math.min(new Date(`${yr}-07-01`).getTime(), now);
          result.accountAgeDays = Math.floor((now - mid) / 86400000);
          result.debug.yearOnlyFallback = true;
        }
      }
    }

    // ── Detailed seller ratings (1–5) ──
    // Short, currency-free gap between the label and the number, so a
    // nearby "Postage: £3.99" can never be read as a 3.99 star rating.
    const gap = '[^\\d£$€]{0,30}';
    // UK labels: Accurate description, Reasonable postage cost, Postage speed,
    // Communication. US labels use "shipping"; older pages say "dispatch time".
    const num = '([1-5](?:\\.\\d)?)\\b';
    const starPatterns = {
      itemAsDescribed: new RegExp(`(?:accurate\\s+description|item\\s+as\\s+described)${gap}${num}`, 'i'),
      communication:   new RegExp(`communication${gap}${num}`, 'i'),
      dispatchTime:    new RegExp(`(?:postage\\s+speed|shipping\\s+speed|dispatch\\s+time)${gap}${num}`, 'i'),
      postage:         new RegExp(`(?:reasonable\\s+(?:postage|shipping)\\s+cost|postage\\s+and\\s+packaging\\s+charges)${gap}${num}`, 'i'),
    };
    for (const [key, regex] of Object.entries(starPatterns)) {
      const m = bodyText.match(regex);
      const raw = m && m[1];
      if (raw) {
        const val = parseFloat(raw);
        if (val >= 1 && val <= 5) result.starRatings[key] = val;
      }
    }
  } catch (err) {
    result.debug.error = err.message;
  }

  return result;
}
