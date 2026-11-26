# LocalPress — Zero-Cloud WebAssembly File & Video Compression

100% client-side local video, PDF, and image compression in your browser via WebAssembly — **zero file uploads**, working across Windows, macOS, and Chromebooks.

> [!WARNING]
> **Project Status — Work in Progress (Not Fully Ready)**
> This project is currently under active development and is **not fully ready for production**. Some parts, features, or workflow steps will fail or behave unexpectedly. We are actively working on fixing all remaining issues.

## Key Features
- **Zero-Cloud Privacy**: Files never leave browser memory. Verified `0 B uploaded` live fetch guard + `COOP`/`COEP` (`credentialless`) cross-origin isolation for multi-threaded `SharedArrayBuffer` Wasm.
- **Simple Target Presets (No Complicated Settings)**:
  - **Discord (25 MB)** (`24.3 MB` safe target)
  - **Email (20 MB)** (`19.3 MB` safe target)
  - **Web (2 MB)** (`1.9 MB` strict target for web forms & portals)
  - Optional custom **Target File Size Slider** (`0.5 MB – 100 MB`) + sound removal toggle
- **Real In-Browser Compression Engines**:
  - **Video**: `@ffmpeg/ffmpeg` Wasm (multi-threaded `@ffmpeg/core-mt` when `crossOriginIsolated`, single-threaded fallback otherwise, plus built-in browser `MediaRecorder` hardware codec fallback if offline/CDN blocked).
  - **PDF**: Pure-TypeScript structural PDF parser + embedded JPEG recompression + native `FlateDecode` stream compression preserving selectable legal text, with adaptive raster fallback when needed.
  - **Images**: Canvas binary-search target-size compressor.
- **100% Free Forever (All Features Included)**: Unlimited single-file and multi-file batch queue compression plus offline pure-TS `.zip` archive download — no paywalls, trials, or subscriptions.

## Local Development & Verification

```bash
npm install
npm run typecheck
npm test
npm run build
npm run preview
```

## Deploy (Netlify / Vercel)

`netlify.toml`, `public/_headers`, `public/_redirects`, and `vercel.json` are pre-configured with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless` for `SharedArrayBuffer` Wasm support.

- **Netlify Drag & Drop (zero CLI):** Build with `npm run build` and drop the `dist/` folder at `https://app.netlify.com/drop`.
- **Netlify CLI:** `npx netlify-cli deploy --prod --dir=dist`
- **Vercel CLI:** `npx vercel --prod`
