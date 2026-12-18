# PhotoClipper

**PhotoClipper** is a Chrome & Brave (Manifest V3) browser extension and companion web simulator that automatically crops social media screenshots **in-place** inside **Google Photos** and extracts the source account handle for quick attribution.

Instead of downloading, manually cropping, and re-uploading images, PhotoClipper operates directly on Google Photos' native **Edit → Crop** handles and **Info** panel—supporting **Instagram** (Feed & Story), **TikTok** (Feed, LIVE, and Clear Mode), **Facebook**, and plain photos with trimmable borders.

---

## Features

- **In-Place Google Photos Crop Automation**: Automatically opens Google Photos' native **Edit → Crop** editor, drags the grab handles to the exact photo bounds with closed-loop auto-zoom calibration, and stops cleanly so you can review and click **Save** (or **Save as copy**).
- **Dual-Zone Visual Verification (Pass 1 → Pass 2)**: After the initial crop pass, captures both the inside and dimmed outside margin of the crop frame to detect over-cropping or leftover borders, then performs a precision refinement pass if needed.
- **Standard Aspect-Ratio Snapping**: Gently snaps near-standard crop frames (`1:1`, `4:5`, `3:4`, `2:3`, `9:16`, `5:4`, `4:3`, `3:2`, `16:9`) to clean photographic ratios without cutting off content.
- **Hybrid Detection Engines**:
  - **Auto (Recommended)**: Uses Gemini Vision API with automatic fallback to the 100% offline local pixel + OCR engine if the API is unavailable or slow.
  - **Local Offline**: Runs entirely inside the browser—zero external API calls—combining deterministic RGBA border scanning with bundled **Tesseract.js WASM** OCR inside an MV3 Offscreen Document.
  - **Gemini Vision**: Server-side multimodal vision analysis via `/api/analyze-screenshot`.
- **Source Attribution & Auto-Clipboard**: Formats detected accounts consistently and writes them to Google Photos' description field (when available) or copies them automatically to the clipboard:
  - `Instagram @username`
  - `TikTok @username`
  - `Facebook: Account Name`
- **Anti-Stories-Tray & Zoomed-Screenshot Guard**: Anchors username extraction strictly to the main post's own header, caption author line, or Story/TikTok overlay. Rejects horizontal Stories avatar circles (*"Cerita Anda"* / *"Your story"*) and `"Liked by"` / `"Disukai oleh"` lines so pinch-zoomed screenshots never pick up another user's handle.
- **Non-Failing Plain-Photo & Clear-Mode Fallback**: Handles TikTok Clear Mode, Instagram Story comment bars (*"Kirim pesan"*), TikTok LIVE comment bars, and screenshots without usernames cleanly by proceeding with border-only cropping.
- **Interactive Web Simulator & Debug Console**: Includes a live Google Photos simulator in the web app for testing built-in or uploaded screenshots, editing keyboard shortcuts, inspecting step-by-step logs, importing extension debug JSON exports, and downloading the ready-to-load extension `.zip`.

---

## Tech Stack

- **Frontend / Companion Studio**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend Server**: Express (`server.ts`), `@google/genai`, `JSZip`
- **Offline OCR**: `tesseract.js` v7 + `@tesseract.js-data/eng` (bundled locally in both the web server `/ocr/*` routes and the extension ZIP—no external CDN requests)
- **Browser Extension**: Chrome / Brave Manifest V3 (Service Worker, Content Script, Offscreen Document for WASM OCR, Popup, Options page)
- **Testing**: Node.js built-in test runner (`node:test` via `tsx`)

---

## Project Structure

```text
.
├── server.ts                        # Express server: Gemini Vision proxy, /api/extension/zip, local /ocr/* assets
├── index.html                       # Web app entry point
├── scripts/
│   └── build-extension-zip.ts       # CLI script to package the MV3 extension into release/*.zip
├── .github/workflows/
│   └── release-extension.yml        # Automated GitHub workflow for extension ZIP releases
└── src/
    ├── App.tsx                      # Companion app shell (Simulator, Shortcuts, Debug Logs, Extension Package)
    ├── types.ts                     # Shared TypeScript interfaces
    ├── components/
    │   ├── GooglePhotosSimulator.tsx
    │   ├── ShortcutManagerView.tsx
    │   ├── DebugLogView.tsx
    │   └── ExtensionPackageView.tsx
    ├── data/
    │   └── samples.ts               # Built-in sample screenshot fixtures
    └── utils/
        ├── cropEngine.ts            # Deterministic RGBA photo-bound scanner, ratio snapper, dual-zone verifier
        ├── localUsernameOcr.ts      # Post-anchored ROI planner, Stories-tray detector, OCR username parser
        ├── localOcrBrowser.ts       # Browser Tesseract.js WASM runner for the web simulator
        ├── formatter.ts             # Account description formatter, CropBox validator, structured error catalog
        ├── shortcuts.ts             # Shortcut parser, validator, and Chrome manifest key mapper
        ├── extensionBuilder.ts      # Generates all MV3 extension files (manifest, background, content, offscreen, UI)
        ├── extensionZip.ts          # Packages generated files, PNG icons, and offline OCR vendor assets into a ZIP
        ├── logger.ts                # Structured log storage, JSON/text export, and extension log importer
        └── *.test.ts                # Unit tests for crop engine, local OCR, formatter, shortcuts, and extension build
```

---

## Getting Started

### Prerequisites

- **Node.js** v20 or later
- **npm** (or **bun**)
- A Google Gemini API key (optional if you only use the **Local Offline** engine)

### Installation

1. Clone the repository and install dependencies:

   ```bash
   npm install
   ```

2. Create a `.env` file from `.env.example`:

   ```bash
   cp .env.example .env
   ```

3. Configure environment variables in `.env`:

   | Variable | Required | Description |
   | --- | --- | --- |
   | `GEMINI_API_KEY` | Optional* | Server-side Gemini API key used by `/api/analyze-screenshot`. (*Not required for Local Offline mode.) |
   | `APP_URL` | Optional | Public deployment URL baked into generated extension packages as the default API endpoint. |

4. Start the development server (runs Express + Vite middleware on port `3000`):

   ```bash
   npm run dev
   ```

   Open `http://localhost:3000` in your browser.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the Express + Vite development server on port `3000`. |
| `npm run build` | Builds the production frontend bundle into `dist/`. |
| `npm run start` | Runs the production server (`node server.ts`). |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`). |
| `npm run build:extension` | Packages the MV3 Chrome/Brave extension (including offline Tesseract WASM assets) into `release/photoclipper-extension-v<version>.zip`. |
| `npx tsx --test src/utils/*.test.ts` | Runs the full unit test suite (crop detection, Stories-tray guard, OCR parsing, formatting, shortcuts, and extension ZIP integrity). |

---

## Installing the Chrome / Brave Extension

You can obtain the extension package in any of three ways:

1. **From the running web app**: Click **Unduh Ekstensi (.zip)** in the top bar (served by `GET /api/extension/zip`).
2. **Locally via CLI**: Run `npm run build:extension` and locate the ZIP in `release/`.
3. **From GitHub Releases**: Download the attached `photoclipper-extension-v*.zip` artifact.

### Load Unpacked in Chrome or Brave

1. Extract the downloaded `.zip` archive. It contains a single `photoclipper-extension/` folder.
2. Open `chrome://extensions` (Chrome) or `brave://extensions` (Brave).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the extracted `photoclipper-extension/` folder.
5. Open any photo on `https://photos.google.com/` to see the floating PhotoClipper badge or trigger a workflow with a keyboard shortcut.

> **Updating an existing installation**: Extract the new ZIP over the same `photoclipper-extension/` folder, click the **Reload** icon on `chrome://extensions` (or `brave://extensions`), and refresh your Google Photos tab.

---

## Default Keyboard Shortcuts

Shortcuts work inside Google Photos lightbox view (and can be customized in the extension's **Options** page or the web studio's **Shortcuts** tab):

| Action | Default Key (In-Page) | Chrome Command Backup |
| --- | --- | --- |
| **Crop & Copy/Write Description** | `1` | `Alt+Q` |
| **Crop Only** | `2` | `Alt+W` |
| **Detect Description Only** | `3` | `Alt+S` |

---

## API Endpoints

| Method & Path | Description |
| --- | --- |
| `GET /api/health` | Returns service status, active extension version, and whether `GEMINI_API_KEY` is configured. |
| `POST /api/analyze-screenshot` | Runs Gemini Vision analysis for screenshot bounds & source account attribution, or dual-zone post-crop visual verification (`task: "verify_crop"`). |
| `GET /api/extension/zip` | Dynamically builds and streams the ready-to-load MV3 extension `.zip` archive with the current server URL baked in. |
| `GET /ocr/*` | Serves local Tesseract.js worker, WASM core (`tesseract-core-lstm.wasm.js`), and `eng.traineddata.gz` for offline simulator OCR. |

---

## Privacy & Offline Operation

- In **Local Offline** mode, screenshots never leave your browser—both pixel boundary detection and Tesseract.js WASM OCR execute locally using files bundled inside the extension.
- In **Auto** or **Gemini Vision** mode, a downscaled JPEG snapshot of the currently active photo is sent solely to your configured PhotoClipper backend endpoint (`/api/analyze-screenshot`) for analysis and is not stored on the server.
- No analytics, telemetry, or third-party CDN requests are made by the extension.
