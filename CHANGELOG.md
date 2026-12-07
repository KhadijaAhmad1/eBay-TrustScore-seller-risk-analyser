# Changelog

## 1.2.0

### Fixed
- Seller profile enrichment never ran: the content script called `chrome.tabs.getCurrent`, which content scripts cannot use, so account age and detailed seller ratings were never read.
- Popup crashed when rendering any report, because price is not scored and its breakdown entry is `null`.
- Popup could show the report from a different listing. Reports are now stored per tab and matched to the item.
- Sellers with fewer than 10 ratings were not detected: the feedback-count pattern needed at least two digits.
- Registered business sellers lost 5 points on listing quality (a cap of 10 on a 15-point signal).
- A genuine 99.0% positive rate was treated as missing data.
- "Ukraine" was read as UK, and UK towns not on a short list were flagged as overseas.
- Page text (item location, member-since date) was inserted into the page as HTML. All text is now escaped.
- Profile lookups always went to ebay.co.uk, even from ebay.com listings.
- A profile tab could stay open if the service worker restarted. State now lives in `chrome.storage.session`, with a timeout.
- The overlay waited on "Checking seller profile…" forever when a profile could not be read.
- Claude summaries were blocked by CORS (missing `anthropic-dangerous-direct-browser-access` header); Gemini keys were sent in the URL.
- The high-risk summary could say "0 high-risk signals detected".

### Changed
- The delivery record now uses eBay's detailed seller ratings for postage speed and cost; the old estimate from feedback rate is only a fallback and is marked as estimated.
- The toolbar badge shows the score in the risk colour, instead of a fixed "!".
- Seller profiles are cached for 24 hours, so other listings from the same seller don't open another tab.
- AI model fields are editable, with current model names suggested. Chrome asks permission before contacting an AI provider.
- The demo now runs the extension's own scoring engine instead of an outdated copy that still scored price.
- README and methodology now match the code: five scored signals (25/30/20/15/10), price not scored, heuristic thresholds rather than research-derived ones.

### Added
- Unit tests (`npm test`) and a GitHub Actions workflow.
- Extension icons in the manifest.
