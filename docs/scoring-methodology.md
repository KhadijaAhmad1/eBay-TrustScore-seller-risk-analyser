# Scoring methodology

TrustScore adds up five independently scored signals into one score from 0 to 100. The code is in [`extension/background/scoring-engine.js`](../extension/background/scoring-engine.js) and the behaviour described here is covered by [`tests/scoring-engine.test.js`](../tests/scoring-engine.test.js).

The thresholds are **hand-set heuristics** based on how eBay presents seller quality (eBay's own "Top Rated" standards, the typical positive-feedback rate, detailed seller ratings). They have not been fitted to dispute or fraud data. Treat the score as a structured checklist, not a probability.

---

## Principle: only penalise what was actually read

eBay's page layout changes often, so scraping sometimes fails. A signal that couldn't be read:

- gets a **neutral** score (about half its maximum), not zero and not full marks
- is marked `confirmed: false` and shown as `~ estimated` in the overlay
- never creates a warning flag

When three or more signals are unconfirmed, the report adds an info flag. When two or fewer signals are confirmed, the summary says the score is provisional.

---

## Signals

### 1. Feedback volume (25 points)

| Ratings | Points |
|--------:|-------:|
| 1,000+ | 25 |
| 500–999 | 21 |
| 100–499 | 16 |
| 50–99 | 10 |
| 10–49 | 6 |
| 0–9 | 2, plus a warning |
| not found | 12 (neutral) |

A small number of ratings is not bad in itself, but it gives buyers less evidence to go on.

### 2. Positive feedback rate (30 points)

| Positive | Points | Flag |
|---------:|-------:|------|
| 99.5%+ | 30 | |
| 99.0–99.4% | 26 | |
| 98.0–98.9% | 20 | |
| 95.0–97.9% | 12 | warning |
| 90.0–94.9% | 6 | warning |
| under 90% | 0 | danger |
| not found | 15 (neutral) | |

This has the highest weight because it is the most direct record of how past buyers were treated. Most established sellers sit above 98%, so small drops below that matter.

### 3. Account age (20 points)

Read from "Member since" on the seller's profile page.

| Age | Points | Flag |
|-----|-------:|------|
| 5+ years | 20 | |
| 2–5 years | 16 | |
| 1–2 years | 12 | |
| 6–12 months | 8 | |
| 30 days–6 months | 4 | warning |
| under 30 days | 0 | danger |
| unknown, under 10 ratings | 4 | (already flagged under volume) |
| unknown | 10 (neutral) | |

Newly created accounts are a common feature of scam listings. An account with only a year ("Member since 2019") is dated to mid-year.

### 4. Listing quality (15 points)

Starts at 15, then:

| Condition | Change |
|-----------|-------:|
| No returns accepted | −4, warning |
| Item location names a country other than the UK | −3, warning |
| More than 50 available | −2, info |
| Registered business seller | +2 (capped at 15) |

Business sellers on eBay UK have to meet consumer-law duties, such as the right to cancel, which partly offsets other listing issues. A town or county with no country, such as "Stoke-on-Trent", is not treated as overseas (see [`location.js`](../extension/content/location.js)).

### 5. Delivery record (10 points)

Uses the average of eBay's detailed seller ratings for **postage speed** and **postage cost**, out of 5:

| Average | Points | Flag |
|--------:|-------:|------|
| 4.9+ | 10 | |
| 4.8 | 8 | |
| 4.6–4.7 | 6 | |
| 4.4–4.5 | 3 | warning |
| under 4.4 | 0 | danger |

If those ratings aren't available, the score falls back to a rough estimate from the positive-feedback rate (8, 5 or 2 points), marked as unconfirmed.

### Price: not scored

A fair price check needs sold-listing prices for the same item and condition. That data comes from eBay's Marketplace Insights API, which needs an approved API key and OAuth, so the extension doesn't score price. `breakdown.priceAnomaly` is `null` and the overlay says that price isn't scored. Adding it is the first item on the roadmap.

---

## Risk bands

| Score | Level |
|------:|-------|
| 85–100 | Low |
| 65–84 | Moderate |
| 40–64 | High |
| 0–39 | Very high |

A seller with every signal confirmed at the top band scores 100. If nothing at all can be read, the neutral scores add up to 60, which lands in the high-risk band, and the summary says the score is provisional. That's deliberate: with no evidence either way, the extension asks for caution rather than reassuring the buyer.

---

## Possible improvements

1. **Category weights:** fraud patterns differ between, for example, electronics and clothing.
2. **Negative feedback text:** pull out recurring complaints (not as described, never arrived).
3. **Calibration:** if labelled outcomes became available (for example, from buyers who report problems), fit the thresholds to data instead of setting them by hand.
