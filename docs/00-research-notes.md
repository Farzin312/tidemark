# Verified External Research Baseline (2026-11-30)

> This document synthesizes primary web research conducted on 2026-11-30. **Verified Findings** reflect documented behaviors, licenses, and platform specifications observed in current documentation and industry reports; **Hypotheses to Validate** reflect engineering/UX assumptions to test during implementation and benchmarking.

---

## 1. Competitive Landscape & User Pain Points

### Verified Findings
- **The Fragmentation Dilemma:** Fitness-focused users routinely stitch together a nutrition tracker (MyFitnessPal or Cronometer), an adaptive expenditure coach (MacroFactor), and a strength-training log (Hevy), incurring multiple recurring subscriptions (~$60–$80/yr each) and isolated data silos with zero shared context.
- **MyFitnessPal (MFP):**
  - *Strengths:* Massive crowdsourced database (especially restaurant chains) and broad social recognition.
  - *Pain Points:* Aggressive monetization (ad-heavy free tier, paywalled/restricted barcode scanning), high annual subscription cost (~$79.99+/yr), and severe **database pollution** (crowdsourced duplicates, misspellings, blatantly wrong macro entries forcing users to hunt for verified items).
- **MacroFactor:**
  - *Strengths:* Adaptive TDEE / expenditure estimation and weekly macro adjustments grounded in scale weight vs. intake; non-punitive coaching tone around adherence blips.
  - *Pain Points:* Rigid algorithmic coaching philosophy (awkward for users wanting manual micro-adjustments or intuitive cycles), no free tier (~$72/yr), and rudimentary lifting/strength tracking that cannot replace a dedicated workout log.
- **Cronometer:**
  - *Strengths:* Clinical-grade data integrity (USDA/NCCDB curated databases) and comprehensive micronutrient tracking (84+ vitamins, minerals, amino acids).
  - *Pain Points:* Dense, clinical UI with a steep learning curve for users who simply want calories/protein; deeper trend charts and custom framing paywalled behind Cronometer Gold (~$59.99/yr).
- **Hevy:**
  - *Strengths:* Best-in-class workout entry ergonomics, clean rest timers, intuitive routine building, Apple Watch / Wear OS support.
  - *Pain Points:* Completely blind to nutrition; social-feed framing (followers/likes) adds noise for users seeking a private training diary.
- **Open-Source & Self-Hosted Peers:**
  - **wger (Workout Manager):** 100% free FOSS (**AGPL-3.0**), clean REST API and "Gym Mode" single-tap logging, but sparse community food database and dated/basic UI polish.
  - **SparkyFitness:** Source-available (**non-commercial license — NOT OSI-approved FOSS**), comprehensive Docker-hosted all-in-one (nutrition, barcode, AI vision/label scanning, workouts, hydration, sleep, fasting, wearable sync), but high technical setup barrier (Docker + reverse proxy + HTTPS/SSL requirements for mobile companion sync).

### Hypotheses to Validate
- Unifying verified nutrition + transparent adaptive TDEE + Hevy-grade strength logging behind a persistent natural-language command surface can reduce daily logging friction (taps and seconds-to-log) while preserving manual offline parity.
- Keeping social feeds strictly absent (or opt-in Phase 5 export/sharing) yields a calmer, higher-trust private instrument.

---

## 2. Nutrition Data Sources, Rate Limits & Licensing

### Verified Findings
- **USDA FoodData Central (FDC):**
  - *Datasets:* **Foundation Foods** (deep analytical nutrient profiles with sample metadata), **SR Legacy** (frozen, stable standard reference), **FNDDS** (survey foods), and **Branded Foods** (US packaged labels, updated monthly).
  - *License:* **Public Domain / CC0** — unrestricted copying, modification, and redistribution with zero copyleft requirements.
  - *API & Quotas:* Free `data.gov` API key required (`DEMO_KEY` capped at 30 req/hr). Standard quota is **1,000 requests/hour/IP** (exceeding returns HTTP 429 and blocks for 1 hour). Supports batch endpoint `POST /fdc/v1/foods` to fetch multiple food IDs per call.
  - *Data Risks:* Requires explicit **raw vs. cooked** and bone-in vs. skinless disambiguation (e.g., querying "chicken breast" or "rice" can silently miscalculate 2–3× energy if dry vs. cooked state is guessed).
- **Open Food Facts (API v2 / v3):**
  - *Focus:* Global commercial packaged goods (CPG) indexed by UPC/EAN barcode, plus Nutri-Score, NOVA processing level, allergen tags, and ingredient text.
  - *License:* **ODbL (Open Database License)** for database contents; **CC BY-SA** for product images. ODbL imposes **share-alike copyleft obligations** if Open Food Facts data is merged into a combined derivative database and redistributed.
  - *API & Quotas:* No API key required for reads, **but a custom `User-Agent` header** (`AppName/Version (contact)`) is mandatory. Search endpoints are strictly throttled (~10–30 req/min/IP) and not built for search-as-you-type autocomplete; Open Food Facts recommends bulk exports or local backend caching.
  - *Data Risks:* Crowdsourced accuracy varies (typos, missing micronutrients, regional label drift).

### Architectural Implications (Binding Defaults)
1. **License Isolation:** Keep USDA Foundation / SR Legacy (CC0) as the seeded canonical core. Fetch and cache Open Food Facts (ODbL) records **at runtime per self-hosted instance** in an isolated source-attributed layer (`food_sources` + runtime instance cache) — **never** bundle redistributed derivative databases mixing OFF + proprietary/app data so ODbL copyleft does not contaminate the platform or user exports.
2. **Untrusted Text Handling:** Treat OFF ingredient lists, product titles, and scraped recipe URLs as untrusted data (sanitize against XSS and prompt injection before passing to any LLM).
3. **Unknown != Zero:** Missing nutrient fields in FDC Branded or OFF records must remain `NULL` (`unknown`) with explicit completeness percentages, never coerced to `0`.

---

## 3. iOS Safari & Installed PWA Technical Constraints

### Verified Findings
- **Web Push Notifications:**
  - Works on iOS 16.4+ **ONLY when installed to the Home Screen** (`Add to Home Screen`). Inside standard Safari tabs, `navigator.pushManager` is undefined.
  - Permission prompt **must** fire synchronously inside an explicit user gesture.
  - **EU DMA Caveat:** Standalone PWA behavior and home-screen web push in the EU have faced regulatory disruptions/limitations — treat iOS push as best-effort with graceful degradation.
- **IndexedDB & Offline Storage:**
  - Supported in both iOS Safari tabs and installed Home Screen PWAs.
  - **Aggressive Eviction:** iOS Safari/WebKit can purge IndexedDB and Cache Storage without warning after prolonged inactivity (often ~7–14 days unused) or OS storage pressure.
  - *Implication:* IndexedDB is a **write-ahead mutation queue + read-through cache** (using idempotency keys), **never** the sole durable source of truth.
- **Barcode Scanning (`getUserMedia` + WASM):**
  - **Apple WebKit / iOS Safari does NOT support `window.BarcodeDetector`.**
  - *Solution:* Use `zxing-wasm` / `barcode-detector` ponyfill inside a **Web Worker** (fallback when native `BarcodeDetector` is absent), throttled to **~150–300ms** frames, cropping to a central **Region of Interest (ROI)** canvas to minimize battery/thermal load.
  - *Camera Constraints:* Use `{ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, focusMode: { ideal: 'continuous' } } }` (avoid 4K WASM overhead and avoid 640×480 horizontal blur on 1D UPC/EAN bars; handle multi-lens macro focus quirks gracefully with manual barcode numeric input fallback).
  - *PWA Background/Resume Bug:* iOS PWAs frequently suffer black/frozen `<video>` tracks after backgrounding; explicitly `stop()` all `MediaStream` tracks on `visibilitychange` / unmount and re-acquire cleanly on foreground.
- **Voice Input & Audio Playback (`AVAudioSession` Lockup):**
  - `webkitSpeechRecognition` is inconsistent in installed Home Screen PWAs and relies on Apple's cloud dictation engine.
  - **WebKit Hardware Lockup Bug:** Using `webkitSpeechRecognition` / microphone capture followed by HTML5 `<audio>`/`<video>` playback switches WebKit's native `AVAudioSession` to playback mode and often **fails to return to recording mode**, causing subsequent `SpeechRecognition.start()` calls to fail silently.
  - *Implication:* Make `MediaRecorder` audio capture -> pluggable server/local STT adapter (e.g., local Whisper or OpenAI-compatible `/audio/transcriptions`) the **reliable primary voice path**; offer `webkitSpeechRecognition` strictly as an optional zero-backend browser fallback with explicit stream teardown and documented iOS caveats; keep TTS strictly optional and off by default.
- **Apple HealthKit:**
  - Browser PWAs have **NO direct access to Apple HealthKit**. Phase 4 wearable sync requires either supported vendor cloud/REST APIs or an explicit native bridge/shortcut companion.

---

## 4. External MCP Server & OAuth 2.1 Security Spec (2025–2026)

### Verified Findings
- **Transport:** Modern remote MCP uses **Streamable HTTP** (alongside local `stdio` for desktop clients).
- **Authorization Standard (OAuth 2.1 Resource Server):**
  1. Unauthenticated requests receive `HTTP 401` with `WWW-Authenticate` referencing **Protected Resource Metadata (RFC 9728)** at `/.well-known/oauth-protected-resource`.
  2. Clients perform **OAuth 2.1 Authorization Code Flow + mandatory PKCE (`S256`)** — OAuth Implicit Grant is disallowed.
  3. Clients pass **RFC 8707 Resource Indicators** (`resource` URI) binding issued tokens strictly to the exact MCP server URL.
  4. **Forbidden Anti-Patterns:**
     - **No Token Passthrough:** Validate token signature, issuer, expiry, scopes, and RFC 8707 audience at the HTTP boundary; never forward client tokens blindly downstream.
     - **Confused Deputy Prevention:** Dynamic Client Registration (DCR) and static client bindings must require explicit per-client user consent screens showing client identity and requested scopes.
     - **Session Hijacking Guard:** Strictly bind every Streamable HTTP `session_id` to the authenticated `user_id` (`(user_id, session_id)` tuple verification on every request).
- **Consumer Subscription vs API Billing Honesty:**
  - Consumer chat subscriptions (e.g., ChatGPT Plus, Claude Pro/Max) do **not** provide programmable API keys for the app's own internal Agent Gateway; however, external assistants that support MCP (e.g., Claude Desktop / compatible local MCP hosts) can connect *into* the platform's authenticated MCP server via `stdio` or OAuth 2.1 Streamable HTTP where supported by that client.

---

## 5. Adaptive Energy Expenditure & Weight Trend Science

### Verified Findings
- **Energy Balance Law:**
  - $\text{TDEE} = \text{Mean}(\text{Calorie Intake}) - \left(\frac{dW_{\text{trend}}}{dt} \times \text{Energy Density of Tissue}\right)$ (classically ~7,700 kcal/kg or ~3,500 kcal/lb as an approximation, acknowledging body-composition variability).
- **Signal Processing Over Scale Noise:**
  - Raw scale weight fluctuates daily by 0.5–2.0+ kg due to water, glycogen, sodium, and gut transit.
  - **Time-Decay EWMA (Irregular Weigh-Ins):** $\alpha(\Delta t) = 1 - \exp(-\Delta t / \tau)$ handles skipped days accurately without overweighting stale readings.
  - **2-State Discrete Kalman Filter:** Tracks hidden state vector $[W_{\text{true}}, v_{\text{daily}}]$ (true weight + daily rate of change) with explicit **process noise ($Q$)** and **measurement noise ($R$)**, producing both smoothed trajectory and **dynamic uncertainty / confidence intervals** that naturally widen when weigh-ins are sparse or erratic.
  - **Cold Start & Outlier Dampening:** Initialize TDEE from Mifflin-St Jeor $\times$ activity factor for the first 7–14 days, then recursively blend toward observed expenditure while guarding against low-completeness food-logging days so under-logged days do not falsely suppress estimated TDEE.

### Hypotheses to Validate
- Presenting both raw weigh-ins, Kalman trend line + confidence band, and an inspectable "Show Your Math" expenditure breakdown increases user trust and reduces diet-panic reactions compared to black-box coaching numbers.
