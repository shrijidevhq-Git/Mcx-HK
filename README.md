# Live Gold & Silver Bullion Dashboard

A responsive, mobile-first Indian bullion live rate dashboard displaying gold and silver prices with metallic gold styling.

## Features
- **Live Spot Rates (`SPOT`)**: Fetches real-time `XAU/USD` (Gold), `XAG/USD` (Silver), and `USD/INR` FX rates.
- **Indicative MCX Futures (`FUTURE`)**: Current and next-month Gold & Silver bids, asks, and session High/Low (`H/L`).
- **Retail Product Rates (`PRODUCT`)**: `Gold 99.50`, `Silver 99.99`, and `Gold 99.99 With GST`.
- **Coin Rates Calculator**: Dynamic INR prices for Gold (`1g`–`100g`) and Silver (`10g`–`1 Kg`) coins and bars (Ex. GST & With GST).
- **Rate Settings Drawer**: Customize brand name, auto-refresh interval, import duty %, GST %, dealer premiums, and next-month spreads.
- **Offline Fallback**: Automatically caches the last fetched prices in `localStorage` and falls back gracefully when offline.

## Live Data Sources (Free, No API Key Required)
- Gold (`XAU/USD`): `https://api.gold-api.com/price/XAU`
- Silver (`XAG/USD`): `https://api.gold-api.com/price/XAG`
- USD/INR: `https://open.er-api.com/v6/latest/USD` (fallback: `https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR`)

## Local Usage
Open `index.html` directly or serve with any static HTTP server:

```bash
python3 -m http.server 4173
```
