/* ==========================================================================
   Live Gold & Silver Bullion Rate Dashboard — Application Logic
   Data Sources:
     - Gold (XAU/USD):   https://api.gold-api.com/price/XAU   (Free, CORS)
     - Silver (XAG/USD): https://api.gold-api.com/price/XAG   (Free, CORS)
     - USD/INR FX:       https://open.er-api.com/v6/latest/USD
       (fallback:        https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR)
   ========================================================================== */

(() => {
  "use strict";

  const TROY_OZ_GRAMS = 31.1034768;
  const STORAGE_KEY_SETTINGS = "bullion_dashboard_settings_v1";
  const STORAGE_KEY_CACHE = "bullion_dashboard_cache_v1";
  const STORAGE_KEY_HL = "bullion_dashboard_hl_v1";

  const DEFAULT_SETTINGS = {
    brandName: "RADHIKA",
    brandSub: "JEWELLERS",
    intervalMs: 10000,
    dutyPct: 6.0,
    gstPct: 3.0,
    goldPremium: 800,
    silverPremium: 1500,
    goldNextSpread: 1480,
    silverNextSpread: 2820,
    microTicks: false,
  };

  const PROMO_SLIDES = [
    {
      eyebrow: "GOLD JEWELLERY AVAILABLE",
      script: "Pure 99.99 Bullion",
      headline: "UNBEATABLE",
      ribbon: "WHOLESALE RATES",
    },
    {
      eyebrow: "CERTIFIED HALLMARK COINS",
      script: "Instant Rate Cut",
      headline: "24K & 999",
      ribbon: "LIVE MCX PRICING",
    },
  ];

  // Runtime state
  let settings = loadJSON(STORAGE_KEY_SETTINGS, { ...DEFAULT_SETTINGS });
  let spotState = loadJSON(STORAGE_KEY_CACHE, {
    xauUsd: null,
    xagUsd: null,
    usdInr: null,
    updatedAt: null,
    fxSource: "open.er-api.com",
  });
  let hlState = loadJSON(STORAGE_KEY_HL, {});
  let prevValues = {};
  let activityLog = [];
  let refreshTimer = null;
  let microTickTimer = null;
  let currentSlide = 0;

  // DOM helper
  const $ = (id) => document.getElementById(id);

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore storage quota errors
    }
  }

  function showToast(msg) {
    const toast = $("toast");
    toast.textContent = msg;
    toast.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  // Formatters
  const fmtInt = (n) => (Number.isFinite(n) ? Math.round(n).toString() : "—");
  const fmtDec = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : "—");
  const fmtINR = (n) =>
    Number.isFinite(n)
      ? "₹" + Math.round(n).toLocaleString("en-IN")
      : "—";

  // Update session High / Low
  function updateHL(key, value, seedSpreadPct = 0.004) {
    if (!Number.isFinite(value) || value <= 0) return { high: value, low: value };
    const existing = hlState[key];
    if (!existing || !Number.isFinite(existing.high) || !Number.isFinite(existing.low)) {
      hlState[key] = {
        high: value * (1 + seedSpreadPct * 0.65),
        low: value * (1 - seedSpreadPct * 0.85),
      };
    } else {
      if (value > existing.high) existing.high = value;
      if (value < existing.low) existing.low = value;
    }
    return hlState[key];
  }

  // Apply price pill value + direction color
  function setPill(id, numericValue, formatter, defaultClass = "pill-neutral") {
    const el = $(id);
    if (!el || !Number.isFinite(numericValue)) return;

    const formatted = formatter(numericValue);
    const prev = prevValues[id];

    let cls = defaultClass;
    if (prev !== undefined) {
      if (numericValue > prev) {
        cls = "pill-up";
      } else if (numericValue < prev) {
        cls = "pill-down";
      } else {
        // retain current visual state if unchanged
        cls = el.classList.contains("pill-up")
          ? "pill-up"
          : el.classList.contains("pill-down")
          ? "pill-down"
          : defaultClass;
      }
    }

    el.textContent = formatted;
    el.classList.remove("pill-up", "pill-down", "pill-neutral");
    el.classList.add(cls);

    if (prev !== undefined && numericValue !== prev) {
      el.classList.add("pill-flash");
      setTimeout(() => el.classList.remove("pill-flash"), 260);
    }

    prevValues[id] = numericValue;
  }

  function setHL(highId, lowId, hl, formatter) {
    const hi = $(highId);
    const lo = $(lowId);
    if (hi && Number.isFinite(hl.high)) hi.textContent = formatter(hl.high);
    if (lo && Number.isFinite(hl.low)) lo.textContent = formatter(hl.low);
  }

  function logActivity(label, newVal, prevVal, formatter) {
    if (prevVal === undefined || !Number.isFinite(prevVal) || newVal === prevVal) return;
    const diff = newVal - prevVal;
    const now = new Date();
    const timeStr = now.toLocaleTimeString("en-IN", { hour12: true });
    activityLog.unshift({
      label,
      price: formatter(newVal),
      diff: `${diff >= 0 ? "+" : ""}${formatter(diff)}`,
      up: diff >= 0,
      time: timeStr,
    });
    if (activityLog.length > 15) activityLog.pop();
    renderActivity();
  }

  function renderActivity() {
    const container = $("activity-list");
    if (!container) return;
    if (!activityLog.length) {
      container.innerHTML = `<div class="activity-empty">Monitoring live feed for price ticks...</div>`;
      return;
    }
    container.innerHTML = activityLog
      .map(
        (item) => `
      <div class="activity-item">
        <div>
          <strong>${item.label}</strong>
          <div style="font-size:0.66rem;color:#7a705f">${item.time}</div>
        </div>
        <div style="text-align:right">
          <div><strong>${item.price}</strong></div>
          <div class="${item.up ? "dir-up" : "dir-down"}">${item.diff}</div>
        </div>
      </div>`
      )
      .join("");
  }

  // Derive Indian bullion & MCX-style rates from live spot + settings
  function renderRates(xauUsd, xagUsd, usdInr) {
    if (!Number.isFinite(xauUsd) || !Number.isFinite(xagUsd) || !Number.isFinite(usdInr)) return;

    const dutyFactor = 1 + (Number(settings.dutyPct) || 0) / 100;
    const gstFactor = 1 + (Number(settings.gstPct) || 0) / 100;

    // Raw landed cost in INR
    const goldPer10gBase = ((xauUsd * usdInr) / TROY_OZ_GRAMS) * 10 * dutyFactor;
    const silverPerKgBase = ((xagUsd * usdInr) / TROY_OZ_GRAMS) * 1000 * dutyFactor;

    // Retail bullion sell rates
    const gold9999 = goldPer10gBase + (Number(settings.goldPremium) || 0);
    const gold9950 = gold9999 * (99.5 / 99.99) - 180;
    const gold9999Gst = gold9999 * gstFactor;
    const silver9999 = silverPerKgBase + (Number(settings.silverPremium) || 0);

    // Indicative MCX futures (Bid/Ask spread)
    const goldFutMid = goldPer10gBase;
    const goldFutBid = goldFutMid - 15;
    const goldFutAsk = goldFutMid + 15;

    const silverFutMid = silverPerKgBase;
    const silverFutBid = silverFutMid - 28;
    const silverFutAsk = silverFutMid + 27;

    const goldNextMid = goldFutMid + (Number(settings.goldNextSpread) || 0);
    const silverNextMid = silverFutMid + (Number(settings.silverNextSpread) || 0);

    // Spot bid/ask
    const xauBid = xauUsd - 0.22;
    const xauAsk = xauUsd + 0.22;
    const xagBid = xagUsd - 0.01;
    const xagAsk = xagUsd + 0.01;
    const inrBid = usdInr - 0.005;
    const inrAsk = usdInr + 0.005;

    // Log top-level spot ticks
    logActivity("GOLD $ (XAU/USD)", xauUsd, prevValues._xauRaw, (v) => "$" + v.toFixed(2));
    logActivity("SILVER $ (XAG/USD)", xagUsd, prevValues._xagRaw, (v) => "$" + v.toFixed(2));
    logActivity("INR $ (USD/INR)", usdInr, prevValues._inrRaw, (v) => v.toFixed(2));
    prevValues._xauRaw = xauUsd;
    prevValues._xagRaw = xagUsd;
    prevValues._inrRaw = usdInr;

    // Update Product SELL pills
    setPill("val-gold-9950", gold9950, fmtInt, "pill-down");
    setPill("val-silver-9999", silver9999, fmtInt, "pill-down");
    setPill("val-gold-9999-gst", gold9999Gst, fmtInt, "pill-down");

    // Update Futures pills + H/L
    setPill("fut-gold-bid", goldFutBid, fmtInt, "pill-down");
    setPill("fut-gold-ask", goldFutAsk, fmtInt, "pill-down");
    setHL("fut-gold-high", "fut-gold-low", updateHL("futGold", goldFutMid, 0.005), fmtInt);

    setPill("fut-silver-bid", silverFutBid, fmtInt, "pill-down");
    setPill("fut-silver-ask", silverFutAsk, fmtInt, "pill-down");
    setHL("fut-silver-high", "fut-silver-low", updateHL("futSilver", silverFutMid, 0.008), fmtInt);

    setPill("fut-gold-next-bid", goldNextMid - 24, fmtInt, "pill-up");
    setPill("fut-gold-next-ask", goldNextMid + 24, fmtInt, "pill-neutral");
    setHL("fut-gold-next-high", "fut-gold-next-low", updateHL("futGoldNext", goldNextMid, 0.005), fmtInt);

    setPill("fut-silver-next-bid", silverNextMid - 44, fmtInt, "pill-down");
    setPill("fut-silver-next-ask", silverNextMid + 43, fmtInt, "pill-down");
    setHL("fut-silver-next-high", "fut-silver-next-low", updateHL("futSilverNext", silverNextMid, 0.008), fmtInt);

    // Update Spot pills + H/L
    setPill("spot-gold-bid", xauBid, (v) => fmtDec(v, 2), "pill-down");
    setPill("spot-gold-ask", xauAsk, (v) => fmtDec(v, 2), "pill-up");
    setHL("spot-gold-high", "spot-gold-low", updateHL("spotGold", xauUsd, 0.006), (v) => fmtDec(v, 2));

    setPill("spot-silver-bid", xagBid, (v) => fmtDec(v, 2), "pill-neutral");
    setPill("spot-silver-ask", xagAsk, (v) => fmtDec(v, 2), "pill-neutral");
    setHL("spot-silver-high", "spot-silver-low", updateHL("spotSilver", xagUsd, 0.01), (v) => fmtDec(v, 2));

    setPill("spot-inr-bid", inrBid, (v) => fmtDec(v, 2), "pill-neutral");
    setPill("spot-inr-ask", inrAsk, (v) => fmtDec(v, 2), "pill-neutral");
    setHL("spot-inr-high", "spot-inr-low", updateHL("spotInr", usdInr, 0.002), (v) => fmtDec(v, 2));

    saveJSON(STORAGE_KEY_HL, hlState);

    // Ratios & summary
    const ratio = (xauUsd / xagUsd).toFixed(2);
    $("gold-silver-ratio").textContent = `G/S Ratio: ${ratio}`;
    $("upd-gs-ratio").textContent = ratio;
    $("upd-tax-summary").textContent = `${Number(settings.dutyPct).toFixed(1)}% Duty • ${Number(settings.gstPct).toFixed(1)}% GST`;
    $("upd-fx-source").textContent = spotState.fxSource || "open.er-api.com";
    $("label-gold-gst").textContent =
      Number(settings.gstPct) > 0 ? "Gold 99.99 With GST" : "Gold 99.99 (No GST)";

    // Render Coin Rates tab
    renderCoins(gold9999, silver9999, gstFactor);
  }

  function renderCoins(gold9999Per10g, silver9999PerKg, gstFactor) {
    const goldPerGram = gold9999Per10g / 10;
    const silverPerGram = silver9999PerKg / 1000;

    const goldWeights = [
      { label: "Gold Coin 1g", g: 1, mint: 250 },
      { label: "Gold Coin 2g", g: 2, mint: 350 },
      { label: "Gold Coin 4g", g: 4, mint: 500 },
      { label: "Gold Coin 5g", g: 5, mint: 550 },
      { label: "Gold Coin 8g", g: 8, mint: 700 },
      { label: "Gold Coin 10g", g: 10, mint: 850 },
      { label: "Gold Bar 20g", g: 20, mint: 1200 },
      { label: "Gold Bar 50g", g: 50, mint: 2200 },
      { label: "Gold Bar 100g", g: 100, mint: 3500 },
    ];

    const silverWeights = [
      { label: "Silver Coin 10g", g: 10, mint: 90 },
      { label: "Silver Coin 20g", g: 20, mint: 140 },
      { label: "Silver Coin 50g", g: 50, mint: 260 },
      { label: "Silver Coin 100g", g: 100, mint: 420 },
      { label: "Silver Bar 250g", g: 250, mint: 750 },
      { label: "Silver Bar 500g", g: 500, mint: 1200 },
      { label: "Silver Bar 1 Kg", g: 1000, mint: 1800 },
    ];

    $("gold-coins-list").innerHTML = goldWeights
      .map((item) => {
        const exGst = goldPerGram * item.g + item.mint;
        const withGst = exGst * gstFactor;
        return `
        <div class="rate-row cols-coin">
          <div class="rate-name">${item.label}</div>
          <div class="coin-price">${fmtINR(exGst)}</div>
          <div class="coin-price is-gst">${fmtINR(withGst)}</div>
        </div>`;
      })
      .join("");

    $("silver-coins-list").innerHTML = silverWeights
      .map((item) => {
        const exGst = silverPerGram * item.g + item.mint;
        const withGst = exGst * gstFactor;
        return `
        <div class="rate-row cols-coin">
          <div class="rate-name">${item.label}</div>
          <div class="coin-price">${fmtINR(exGst)}</div>
          <div class="coin-price is-gst">${fmtINR(withGst)}</div>
        </div>`;
      })
      .join("");
  }

  // Connection status UI
  function setStatus(state, message) {
    const hDot = $("header-live-dot");
    const hLabel = $("header-live-label");
    const dDot = $("drawer-status-dot");
    const dText = $("drawer-status-text");
    const errBanner = $("feed-error-banner");

    hDot.classList.remove("is-live", "is-error");
    dDot.classList.remove("is-live", "is-error");

    if (state === "live") {
      hDot.classList.add("is-live");
      dDot.classList.add("is-live");
      hLabel.textContent = "LIVE";
      dText.textContent = "Connected to live feed";
      errBanner.hidden = true;
    } else if (state === "loading") {
      hLabel.textContent = "SYNC";
      dText.textContent = "Refreshing live prices...";
    } else {
      hDot.classList.add("is-error");
      dDot.classList.add("is-error");
      hLabel.textContent = "RETRY";
      dText.textContent = message || "Feed offline — cached";
      errBanner.hidden = false;
      $("feed-error-text").textContent = message || "Unable to reach live API. Showing cached rates.";
    }
  }

  async function fetchWithTimeout(url, ms = 7000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchUsdInr() {
    try {
      const data = await fetchWithTimeout("https://open.er-api.com/v6/latest/USD");
      if (data && data.rates && Number.isFinite(data.rates.INR)) {
        spotState.fxSource = "open.er-api.com";
        return Number(data.rates.INR);
      }
    } catch {
      // try fallback
    }
    const fallback = await fetchWithTimeout("https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR");
    if (fallback && fallback.rates && Number.isFinite(fallback.rates.INR)) {
      spotState.fxSource = "frankfurter.dev";
      return Number(fallback.rates.INR);
    }
    throw new Error("FX API unavailable");
  }

  async function fetchLiveRates(isManual = false) {
    setStatus("loading");
    try {
      const [xauData, xagData, usdInr] = await Promise.all([
        fetchWithTimeout("https://api.gold-api.com/price/XAU"),
        fetchWithTimeout("https://api.gold-api.com/price/XAG"),
        fetchUsdInr(),
      ]);

      const xauUsd = Number(xauData.price);
      const xagUsd = Number(xagData.price);
      if (!Number.isFinite(xauUsd) || !Number.isFinite(xagUsd) || !Number.isFinite(usdInr)) {
        throw new Error("Malformed price payload");
      }

      spotState = {
        ...spotState,
        xauUsd,
        xagUsd,
        usdInr,
        updatedAt: new Date().toISOString(),
      };
      saveJSON(STORAGE_KEY_CACHE, spotState);

      renderRates(xauUsd, xagUsd, usdInr);

      const timeStr = new Date().toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      $("last-sync-label").textContent = `Live spot synced: ${timeStr}`;
      $("drawer-last-updated").textContent = `Last updated: ${timeStr}`;
      setStatus("live");

      if (isManual) showToast("Rates refreshed from live feed");
    } catch (err) {
      if (spotState.xauUsd && spotState.xagUsd && spotState.usdInr) {
        renderRates(spotState.xauUsd, spotState.xagUsd, spotState.usdInr);
        const dt = spotState.updatedAt
          ? new Date(spotState.updatedAt).toLocaleTimeString("en-IN")
          : "cached";
        $("last-sync-label").textContent = `Offline • Showing cached rates (${dt})`;
        setStatus("error", "Live API unreachable. Displaying last cached rates.");
      } else {
        // Seed a clearly labeled reference snapshot so tables & Coin Rates remain inspectable offline
        const fallbackXau = 3653.89;
        const fallbackXag = 42.45;
        const fallbackInr = 92.82;
        spotState = {
          ...spotState,
          xauUsd: fallbackXau,
          xagUsd: fallbackXag,
          usdInr: fallbackInr,
          fxSource: "Offline Reference",
        };
        renderRates(fallbackXau, fallbackXag, fallbackInr);
        $("last-sync-label").textContent = "Offline • Showing reference snapshot";
        $("drawer-last-updated").textContent = "Last updated: Offline snapshot";
        setStatus("error", "Live API unreachable here. Showing reference snapshot.");
      }
      if (isManual) showToast("Could not reach live API");
    }
  }

  // Optional subtle micro-tick simulator (disabled by default)
  function startMicroTicks() {
    clearInterval(microTickTimer);
    if (!settings.microTicks) return;
    microTickTimer = setInterval(() => {
      if (!spotState.xauUsd || !spotState.xagUsd || !spotState.usdInr) return;
      const xau = spotState.xauUsd + (Math.random() - 0.5) * 0.6;
      const xag = spotState.xagUsd + (Math.random() - 0.5) * 0.03;
      const inr = spotState.usdInr + (Math.random() - 0.5) * 0.02;
      renderRates(xau, xag, inr);
    }, 2200);
  }

  function scheduleAutoRefresh() {
    clearInterval(refreshTimer);
    const ms = Number(settings.intervalMs);
    if (ms > 0) {
      refreshTimer = setInterval(() => fetchLiveRates(false), ms);
    }
  }

  // Apply brand & form settings
  function applySettingsToUI() {
    $("header-brand-name").textContent = settings.brandName || "RADHIKA";
    $("header-brand-sub").textContent = settings.brandSub || "JEWELLERS";
    const fullName = `${settings.brandName || "RADHIKA"} ${settings.brandSub || "JEWELLERS"}`.trim();
    $("contact-brand-title").textContent = fullName;
    $("bank-acc-name").textContent = `${fullName} Pvt. Ltd.`;

    $("setting-brand-name").value = settings.brandName;
    $("setting-brand-sub").value = settings.brandSub;
    $("setting-interval").value = String(settings.intervalMs);
    $("setting-duty").value = settings.dutyPct;
    $("setting-gst").value = settings.gstPct;
    $("setting-gold-premium").value = settings.goldPremium;
    $("setting-silver-premium").value = settings.silverPremium;
    $("setting-gold-next").value = settings.goldNextSpread;
    $("setting-silver-next").value = settings.silverNextSpread;
    $("setting-micro-ticks").checked = Boolean(settings.microTicks);
  }

  // Drawer controls
  function toggleDrawer(open) {
    const drawer = $("side-drawer");
    const backdrop = $("drawer-backdrop");
    drawer.classList.toggle("open", open);
    backdrop.classList.toggle("open", open);
    drawer.setAttribute("aria-hidden", String(!open));
    backdrop.setAttribute("aria-hidden", String(!open));
  }

  // Promo Carousel
  function showSlide(index) {
    currentSlide = (index + PROMO_SLIDES.length) % PROMO_SLIDES.length;
    const s = PROMO_SLIDES[currentSlide];
    $("promo-script-line").textContent = s.script;
    $("promo-headline").textContent = s.headline;
    $("promo-ribbon").textContent = s.ribbon;
    document.querySelectorAll(".carousel-dots .dot").forEach((dot, i) => {
      dot.classList.toggle("active", i === currentSlide);
    });
  }

  // Event bindings
  function initEvents() {
    $("open-drawer-btn").addEventListener("click", () => toggleDrawer(true));
    $("close-drawer-btn").addEventListener("click", () => toggleDrawer(false));
    $("drawer-backdrop").addEventListener("click", () => toggleDrawer(false));

    $("header-refresh-btn").addEventListener("click", () => fetchLiveRates(true));
    $("manual-refresh-btn").addEventListener("click", () => fetchLiveRates(true));
    $("banner-retry-btn").addEventListener("click", () => fetchLiveRates(true));

    // Bottom navigation tabs
    document.querySelectorAll(".bottom-nav .nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.tab;
        document.querySelectorAll(".bottom-nav .nav-item").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        const panel = $(targetId);
        if (panel) panel.classList.add("active");
        $("app-content").scrollTop = 0;
      });
    });

    // Save settings
    $("settings-form").addEventListener("submit", (e) => {
      e.preventDefault();
      settings = {
        brandName: $("setting-brand-name").value.trim() || "RADHIKA",
        brandSub: $("setting-brand-sub").value.trim() || "JEWELLERS",
        intervalMs: Number($("setting-interval").value) || 0,
        dutyPct: Number($("setting-duty").value) || 0,
        gstPct: Number($("setting-gst").value) || 0,
        goldPremium: Number($("setting-gold-premium").value) || 0,
        silverPremium: Number($("setting-silver-premium").value) || 0,
        goldNextSpread: Number($("setting-gold-next").value) || 0,
        silverNextSpread: Number($("setting-silver-next").value) || 0,
        microTicks: $("setting-micro-ticks").checked,
      };
      saveJSON(STORAGE_KEY_SETTINGS, settings);
      applySettingsToUI();
      if (spotState.xauUsd) {
        renderRates(spotState.xauUsd, spotState.xagUsd, spotState.usdInr);
      }
      scheduleAutoRefresh();
      startMicroTicks();
      toggleDrawer(false);
      showToast("Settings saved & rates recalculated");
    });

    // Reset settings
    $("reset-settings-btn").addEventListener("click", () => {
      settings = { ...DEFAULT_SETTINGS };
      saveJSON(STORAGE_KEY_SETTINGS, settings);
      applySettingsToUI();
      if (spotState.xauUsd) {
        renderRates(spotState.xauUsd, spotState.xagUsd, spotState.usdInr);
      }
      scheduleAutoRefresh();
      startMicroTicks();
      showToast("Defaults restored");
    });

    // Copy buttons on Bank Details
    document.querySelectorAll(".copy-chip").forEach((chip) => {
      chip.addEventListener("click", async () => {
        const text = chip.dataset.copy;
        try {
          await navigator.clipboard.writeText(text);
          showToast(`Copied: ${text}`);
        } catch {
          showToast(`Copy: ${text}`);
        }
      });
    });

    // Carousel dots
    document.querySelectorAll(".carousel-dots .dot").forEach((dot) => {
      dot.addEventListener("click", () => showSlide(Number(dot.dataset.slide)));
    });
    setInterval(() => showSlide(currentSlide + 1), 6500);
  }

  // Boot
  applySettingsToUI();
  initEvents();

  // Render cached snapshot immediately while live request resolves
  if (spotState.xauUsd && spotState.xagUsd && spotState.usdInr) {
    renderRates(spotState.xauUsd, spotState.xagUsd, spotState.usdInr);
  }

  fetchLiveRates(false);
  scheduleAutoRefresh();
  startMicroTicks();
})();
