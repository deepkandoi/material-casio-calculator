# Offline UPI — PWA

Scan a UPI QR code and pay with **\*99#** (NPCI NUUP / USSD). No internet needed.

## Run it

A service worker needs `https://` or `localhost`, so open the folder through a local server:

```bash
cd upi-offline
python3 -m http.server 8080
# then open http://localhost:8080 on your phone, or http://<your-lan-ip>:8080
```

For the camera on a phone, the page must be on **https://**. The quickest free way to get that:
GitHub Pages, Netlify Drop, Cloudflare Pages — upload the folder, open the URL, then
"Add to Home screen" (Android Chrome) or Share → "Add to Home Screen" (iOS Safari).

## Files

| File | What it is |
|---|---|
| `index.html` | all screens (home, scanner, the four \*99# flows, saved, settings) |
| `app.css` | styles, dark theme, 360 px-first mobile layout |
| `app.js` | routing, USSD code builders, QR parsing, storage, PWA glue |
| `sw.js` | service worker, precaches everything, cache-first |
| `manifest.webmanifest` | install metadata + shortcuts |
| `vendor/jsqr.js` | QR decoder fallback (jsQR 1.4.0, MIT) for browsers without `BarcodeDetector` |
| `icons/` | 192, 512 and maskable 512 app icons |

## \*99# codes used

| Action | Code |
|---|---|
| Send to UPI ID | `*99*1*3*VPA*AMOUNT*REMARK#` |
| Send to mobile | `*99*1*1*MOBILE*AMOUNT*REMARK#` |
| Send to account (IFSC) | `*99*1*5#` then follow the menu |
| Check balance | `*99*3#` then enter UPI PIN |

Source: the public NUUP menu spec (librefin-in/nuup-specification) and NPCI product pages.
Limits: ₹5,000 per transaction, ₹10,000 per day. Jio SIMs do not support \*99#.

## Privacy

Everything is local: payees and recents live in `localStorage`, the camera stream never leaves
the device, and there is no network call in the app. The app only builds the USSD string and
hands it to your phone's dialer — it never sees your UPI PIN.

## Notes / limits

- iOS cannot dial USSD strings programmatically; the code is copied so you can paste it in the dialer.
- Android dialers accept pre-filled USSD strings, but a few OEM dialers truncate long ones — the code is on screen and copyable as a fallback.
- USSD is a plain-text channel: do not send the same payment twice if the reply is slow.
