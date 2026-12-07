# 🛡 eBay TrustScore

**Seller risk analyser for eBay UK: a Chrome extension**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Chrome%20MV3-yellow)](https://developer.chrome.com/docs/extensions/)
[![Tests](https://github.com/KhadijaAhmad1/eBay-TrustScore-seller-risk-analyser/actions/workflows/test.yml/badge.svg)](https://github.com/KhadijaAhmad1/eBay-TrustScore-seller-risk-analyser/actions/workflows/test.yml)
![Status](https://img.shields.io/badge/Status-MVP-green)

---

## What it does

When you open an eBay listing, TrustScore reads the seller's details from the page and the seller's profile, then shows a score out of 100 and a short list of warnings just below the price. You don't need to click anything or research the seller yourself.

Deciding whether a seller is safe usually means checking feedback, account age, returns policy and location by hand. Buyers often skip it. TrustScore does those checks for you on the listing page, where you make the decision.

The score is a **weighted rules engine**, not a trained model. Every rule is in [`scoring-engine.js`](extension/background/scoring-engine.js) and explained in [`docs/scoring-methodology.md`](docs/scoring-methodology.md).

### Signals scored

| Signal | Points | Source |
|--------|-------:|--------|
| Feedback volume | 25 | Number of ratings on the listing's seller card |
| Positive rate | 30 | "% positive" on the seller card |
| Account age | 20 | "Member since" on the seller's profile page |
| Listing quality | 15 | Returns policy, item location, very large quantities, business-seller status |
| Delivery record | 10 | eBay detailed seller ratings for postage speed and cost |
| **Total** | **100** | |

**Price is not scored yet.** A fair price check needs eBay sold-price data, which an extension cannot get without an eBay API key and OAuth. The overlay says so on every listing.

### Missing data is never guessed

If a signal can't be read (eBay changes its page layout often), it gets a neutral score and is marked `~ estimated` in the overlay. A missing value never pushes the score up or down on its own.

### Score bands

| Score | Risk level |
|------:|-----------|
| 85–100 | 🟢 Low risk |
| 65–84 | 🟡 Moderate risk |
| 40–64 | 🔴 High risk |
| 0–39 | 🚨 Very high risk |

### Optional AI summary

In the popup's **AI ⚙** tab you can add your own API key for Claude, OpenAI, Gemini or any OpenAI-compatible endpoint (for example a local Ollama model). The popup then asks the model for a 2–3 sentence plain-English summary of the report. The AI only explains the report and never changes the score. Your key stays in your browser (`chrome.storage.local`), and Chrome asks for permission before the extension can contact the provider.

---

## How it works

```
Listing page                Service worker                    Seller profile page
────────────                ──────────────                    ───────────────────
content.js scrapes   ──▶    scores it (scoring-engine.js)
the seller card             stores report for this tab
                            sets toolbar badge to the score
overlay appears      ◀──    replies with the report
                            │
                            ├─ profile seen in last 24h? use cache
                            └─ otherwise open /usr/<seller>   ──▶  read "Member since" and
                               in a background tab                 detailed seller ratings,
                                                                   then close the tab
overlay updates      ◀──    re-score with profile data
```

eBay builds profile pages in the browser with JavaScript, so a plain `fetch()` only returns an empty page. That's why the extension opens the profile in a background tab for about two seconds. You'll see it appear and close in your tab bar. The result is cached for 24 hours, so other listings from the same seller don't open the profile again.

```
extension/
├── manifest.json                Chrome MV3 manifest
├── icons/
├── background/
│   ├── service_worker.js        Message routing, profile enrichment, badge, cache
│   └── scoring-engine.js        Scoring rules (also used by the demo and tests)
├── content/
│   ├── location.js              UK / overseas item-location check
│   ├── content.js               Listing scraper and overlay
│   └── content.css
└── popup/
    ├── popup.html / .css / .js  Report view and optional AI settings
demo/index.html                  Interactive demo using the same scoring engine
docs/scoring-methodology.md      Scoring rules and their reasoning
tests/                           Unit tests (Node's built-in test runner)
```

---

## Install (developer mode)

1. Clone the repo
   ```bash
   git clone https://github.com/KhadijaAhmad1/eBay-TrustScore-seller-risk-analyser.git
   ```
2. Open Chrome and go to `chrome://extensions`
3. Turn on **Developer mode** (top right)
4. Click **Load unpacked** and choose the `extension/` folder
5. Open any listing on ebay.co.uk or ebay.com

## Try the demo

Open [`demo/index.html`](demo/index.html) in a browser. It runs the same scoring engine as the extension, with sliders and four preset sellers (trusted, new, suspicious, scam).

## Run the tests

Needs Node.js 18 or later. There are no dependencies to install.

```bash
npm test
```

---

## Permissions

| Permission | Why |
|-----------|-----|
| `ebay.co.uk`, `ebay.com` | Read listing and seller profile pages |
| `tabs`, `scripting` | Open and read the seller's profile page in a background tab |
| `storage` | Keep reports for open tabs, the 24-hour profile cache, and your optional AI settings |
| Optional: AI provider host | Requested only when you turn on AI summaries and save a provider |

No data is sent anywhere unless you turn on AI summaries. If you do, only the report (seller statistics, not your personal data) goes to the provider you chose.

---

## Limitations

- eBay changes its page markup without notice. If a signal stops being read, it shows as `~ estimated` rather than giving a wrong score.
- The score thresholds are hand-tuned heuristics, not fitted to dispute data.
- Detailed seller ratings only appear on profiles with enough recent sales.
- The overseas check only flags a location when it names a country other than the UK. A town on its own is not flagged.

## Roadmap

**Done**
- [x] MV3 extension with on-page overlay and popup
- [x] Five-signal scoring engine with data-confidence tracking
- [x] Seller profile enrichment (account age, detailed seller ratings) with caching
- [x] Optional AI summaries (Claude, OpenAI, Gemini, OpenAI-compatible)
- [x] Interactive demo and unit tests

**Next**
- [ ] Price check against sold listings (eBay Marketplace Insights API)
- [ ] Text analysis of recent negative feedback
- [ ] Category-specific weights (for example, electronics vs clothing)
- [ ] Firefox build

---

## Contributing

Issues and pull requests are welcome. Please open an issue before a large change. There is no build step: edit the files in `extension/`, reload the extension in `chrome://extensions`, and run `npm test`.

## Licence

MIT. See [LICENSE](LICENSE).

## Author

Khadija Ahmad · [GitHub](https://github.com/KhadijaAhmad1)
