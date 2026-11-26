import type { EngineMode, VideoCompressionPlan } from "../types/compression";
import {
  getSafeFfmpegThreadCount,
  planVideoCompression,
} from "./bitratePlanner";

export interface VideoMetadata {
  durationSeconds: number;
  width: number;
  height: number;
}

export interface VideoCompressOptions {
  targetBytes: number;
  muteAudio?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number, stage: string) => void;
  onPlanReady?: (plan: VideoCompressionPlan, meta: VideoMetadata) => void;
}

export interface VideoCompressResult {
  blob: Blob;
  outputSize: number;
  engineUsed: EngineMode;
  plan: VideoCompressionPlan;
  metadata: VideoMetadata;
  warnings: string[];
}

interface FFmpegLike {
  on(event: "progress", cb: (evt: { progress: number }) => void): void;
  load(
    config: Record<string, string>,
    options?: { signal?: AbortSignal }
  ): Promise<boolean>;
  writeFile(
    path: string,
    data: Uint8Array,
    options?: { signal?: AbortSignal }
  ): Promise<boolean>;
  exec(
    args: string[],
    timeout?: number,
    options?: { signal?: AbortSignal }
  ): Promise<number>;
  readFile(
    path: string,
    encoding?: string,
    options?: { signal?: AbortSignal }
  ): Promise<Uint8Array | string>;
  deleteFile(
    path: string,
    options?: { signal?: AbortSignal }
  ): Promise<boolean>;
  createDir?(path: string, options?: { signal?: AbortSignal }): Promise<boolean>;
  deleteDir?(path: string, options?: { signal?: AbortSignal }): Promise<boolean>;
  mount?(
    fsType: string,
    options: Record<string, unknown>,
    mountPoint: string
  ): Promise<boolean>;
  unmount?(mountPoint: string): Promise<boolean>;
  terminate?(): void;
}

interface CachedCoreAssets {
  mode: "ffmpeg-mt" | "ffmpeg-st";
  FFmpegCtor: new () => FFmpegLike;
  classWorkerURL: string;
  coreURL: string;
  wasmURL: string;
  workerURL?: string;
}

const FFMPEG_ESM =
  "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm/index.js";
const FFMPEG_WORKER_ESM =
  "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm/worker.js";
const CORE_ST_BASE =
  "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";

const MAX_BROWSER_FALLBACK_BYTES = 100 * 1024 * 1024;
const LARGE_SINGLE_PASS_BYTES = 80 * 1024 * 1024;

let cachedAssets: CachedCoreAssets | null = null;
let cachedFfmpeg: { instance: FFmpegLike; mode: "ffmpeg-mt" | "ffmpeg-st" } | null =
  null;
let activeProgressHandler: ((evt: { progress: number }) => void) | null = null;

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return false;
}

function createAbortError(): Error {
  const err = new Error("Compression stopped");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/**
 * Immediately terminates the active FFmpeg Web Worker (if running) so
 * cancelling a job or leaving the page frees CPU & memory instantaneously.
 */
export function terminateActiveFfmpeg(): void {
  activeProgressHandler = null;
  if (cachedFfmpeg) {
    try {
      cachedFfmpeg.instance.terminate?.();
    } catch {
      // Ignore worker termination errors
    }
    cachedFfmpeg = null;
  }
}

/**
 * Limits progress callbacks so React state updates never flood the main thread
 * during heavy video encoding.
 */
export function createThrottledProgress(
  onProgress?: (percent: number, stage: string) => void,
  minIntervalMs = 250
): (percent: number, stage: string, force?: boolean) => void {
  if (!onProgress) return () => {};
  let lastEmitAt = 0;
  let lastPercent = -1;
  let lastStage = "";

  return (percent: number, stage: string, force = false) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const rounded = Math.max(0, Math.min(100, Math.round(percent)));
    const isTerminal = rounded >= 100 || force;
    const stageChanged = stage !== lastStage;
    const percentChanged = rounded !== lastPercent;

    if (
      isTerminal ||
      (stageChanged && now - lastEmitAt >= 120) ||
      (percentChanged && now - lastEmitAt >= minIntervalMs)
    ) {
      lastEmitAt = now;
      lastPercent = rounded;
      lastStage = stage;
      onProgress(rounded, stage);
    }
  };
}

export function isMultiThreadedWasmSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.crossOriginIsolated) &&
    typeof SharedArrayBuffer !== "undefined"
  );
}

export async function probeVideoMetadata(
  file: File,
  signal?: AbortSignal
): Promise<VideoMetadata> {
  throwIfAborted(signal);
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return { durationSeconds: 10, width: 1280, height: 720 };
  }

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.muted = true;
  video.playsInline = true;

  try {
    return await new Promise<VideoMetadata>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        cleanup();
        reject(createAbortError());
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve({ durationSeconds: 15, width: 1280, height: 720 });
      }, 4500);

      signal?.addEventListener("abort", onAbort, { once: true });

      video.onloadedmetadata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          cleanup();
          resolve({
            durationSeconds: video.duration,
            width: video.videoWidth || 1280,
            height: video.videoHeight || 720,
          });
          return;
        }
        // WebM files created without duration cues report Infinity until seeked
        video.ontimeupdate = () => {
          video.ontimeupdate = null;
          cleanup();
          const dur =
            Number.isFinite(video.duration) && video.duration > 0
              ? video.duration
              : 10;
          resolve({
            durationSeconds: dur,
            width: video.videoWidth || 1280,
            height: video.videoHeight || 720,
          });
        };
        video.currentTime = 1e10;
      };

      video.onerror = () => {
        cleanup();
        resolve({ durationSeconds: 15, width: 1280, height: 720 });
      };

      video.src = url;
    });
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function withTimeoutAndAbort<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  throwIfAborted(signal);
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${label} timed out`));
    }, ms);

    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (val) => {
        cleanup();
        resolve(val);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

async function fetchToBlobURL(
  url: string,
  mimeType: string,
  signal?: AbortSignal,
  onDownloadProgress?: (received: number, total: number) => void
): Promise<string> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Could not download local video tool (${res.status})`);
  }
  // Only trust Content-Length for percentage when response is not compressed
  const isCompressed = Boolean(res.headers.get("content-encoding"));
  const total = isCompressed ? 0 : Number(res.headers.get("content-length") || 0);
  if (!res.body || !onDownloadProgress) {
    const buf = await res.arrayBuffer();
    return URL.createObjectURL(new Blob([buf], { type: mimeType }));
  }

  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;

  while (true) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      onDownloadProgress(received, total);
    }
  }

  return URL.createObjectURL(new Blob(chunks, { type: mimeType }));
}

async function ensureCoreAssets(
  emitProgress: (percent: number, stage: string, force?: boolean) => void,
  signal?: AbortSignal
): Promise<CachedCoreAssets> {
  if (cachedAssets) return cachedAssets;

  emitProgress(6, "Preparing local video tool (saved after first run)...", true);

  const { FFmpeg } = await withTimeoutAndAbort(
    import(/* @vite-ignore */ FFMPEG_ESM),
    10000,
    "FFmpeg module load",
    signal
  );

  // Use the single-worker FFmpeg Wasm core (1 dedicated background Web Worker)
  // rather than core-mt (which pre-spawns 32 Emscripten pthread workers and can
  // stall Chrome UI / tab navigation on large 200+ MB videos).
  const base = CORE_ST_BASE;

  // Same-origin blob module worker avoids cross-origin Worker SecurityError under COEP
  const classWorkerURL = URL.createObjectURL(
    new Blob([`import "${FFMPEG_WORKER_ESM}";`], { type: "text/javascript" })
  );

  const [coreURL, wasmURL] = await Promise.all([
    withTimeoutAndAbort<string>(
      fetchToBlobURL(`${base}/ffmpeg-core.js`, "text/javascript", signal),
      20000,
      "FFmpeg core JS",
      signal
    ),
    withTimeoutAndAbort<string>(
      fetchToBlobURL(
        `${base}/ffmpeg-core.wasm`,
        "application/wasm",
        signal,
        (received, total) => {
          const mb = (received / (1024 * 1024)).toFixed(1);
          const knownTotal = total > 0 && received <= total ? total : 0;
          const pct =
            knownTotal > 0
              ? Math.min(13, 6 + Math.round((received / knownTotal) * 7))
              : Math.min(13, 6 + Math.round((received / (32 * 1024 * 1024)) * 7));
          emitProgress(
            pct,
            knownTotal > 0
              ? `Downloading local video tool (${mb} / ${(knownTotal / (1024 * 1024)).toFixed(0)} MB)...`
              : `Downloading local video tool (${mb} MB)...`
          );
        }
      ),
      60000,
      "FFmpeg Wasm",
      signal
    ),
  ]);

  const assets: CachedCoreAssets = {
    mode: "ffmpeg-st",
    FFmpegCtor: FFmpeg as new () => FFmpegLike,
    classWorkerURL,
    coreURL,
    wasmURL,
  };
  cachedAssets = assets;
  return assets;
}

async function loadFfmpegRuntime(
  emitProgress: (percent: number, stage: string, force?: boolean) => void,
  signal?: AbortSignal
): Promise<{ instance: FFmpegLike; mode: "ffmpeg-mt" | "ffmpeg-st" }> {
  throwIfAborted(signal);
  if (cachedFfmpeg) return cachedFfmpeg;

  const assets = await ensureCoreAssets(emitProgress, signal);
  const ffmpeg: FFmpegLike = new assets.FFmpegCtor();

  const loadConfig: Record<string, string> = {
    classWorkerURL: assets.classWorkerURL,
    coreURL: assets.coreURL,
    wasmURL: assets.wasmURL,
  };
  if (assets.workerURL) {
    loadConfig.workerURL = assets.workerURL;
  }

  try {
    await withTimeoutAndAbort(
      ffmpeg.load(loadConfig, { signal }),
      15000,
      "FFmpeg Wasm initialization",
      signal
    );
  } catch (err) {
    try {
      ffmpeg.terminate?.();
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }

  ffmpeg.on("progress", (evt) => {
    activeProgressHandler?.(evt);
  });
  cachedFfmpeg = { instance: ffmpeg, mode: assets.mode };
  return cachedFfmpeg;
}

async function compressWithFfmpegWasm(
  file: File,
  metadata: VideoMetadata,
  options: VideoCompressOptions,
  emitProgress: (percent: number, stage: string, force?: boolean) => void
): Promise<VideoCompressResult> {
  const signal = options.signal;
  const { instance: ffmpeg, mode } = await loadFfmpegRuntime(emitProgress, signal);
  throwIfAborted(signal);

  const warnings: string[] = [];
  const stamp = Date.now();
  const extMatch = file.name.match(/\.([a-zA-Z0-9]+)$/);
  const inExt = extMatch ? extMatch[1].toLowerCase() : "mp4";
  const safeInputFileName = `input_${stamp}.${inExt}`;
  const mountDir = `/input_${stamp}`;
  const outputName = `output_${stamp}.mp4`;

  const maxThreads = getSafeFfmpegThreadCount(
    undefined,
    mode === "ffmpeg-mt"
  );

  let activePlan = planVideoCompression({
    durationSeconds: metadata.durationSeconds,
    originalBytes: file.size,
    targetBytes: options.targetBytes,
    width: metadata.width,
    height: metadata.height,
    muteAudio: options.muteAudio,
    maxThreads,
  });

  options.onPlanReady?.(activePlan, metadata);

  const onAbort = () => {
    terminateActiveFfmpeg();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let passOffset = 18;
  let passSpan = 76;

  activeProgressHandler = ({ progress }) => {
    if (signal?.aborted) return;
    const clamped = Math.max(0, Math.min(1, progress || 0));
    const pct = Math.min(96, Math.round(passOffset + clamped * passSpan));
    emitProgress(
      pct,
      `Shrinking video in background (${Math.round(clamped * 100)}%)...`
    );
  };

  let inputPath = safeInputFileName;
  let mountedWorkerFs = false;

  emitProgress(14, "Preparing video without uploading...", true);

  // Mount via WORKERFS when available so large videos (e.g. 220 MB) are read
  // directly from disk inside the worker without doubling RAM usage.
  if (
    typeof ffmpeg.createDir === "function" &&
    typeof ffmpeg.mount === "function"
  ) {
    try {
      await ffmpeg.createDir(mountDir, { signal });
      await ffmpeg.mount(
        "WORKERFS",
        { blobs: [{ name: safeInputFileName, data: file }] },
        mountDir
      );
      inputPath = `${mountDir}/${safeInputFileName}`;
      mountedWorkerFs = true;
    } catch {
      mountedWorkerFs = false;
      await ffmpeg.deleteDir?.(mountDir).catch(() => false);
    }
  }

  if (!mountedWorkerFs) {
    throwIfAborted(signal);
    const inputBytes = new Uint8Array(await file.arrayBuffer());
    throwIfAborted(signal);
    await ffmpeg.writeFile(inputPath, inputBytes, { signal });
  }

  try {
    throwIfAborted(signal);
    let exitCode = await ffmpeg.exec(
      [
        "-threads",
        String(maxThreads),
        "-i",
        inputPath,
        ...activePlan.ffmpegVideoArgs,
        "-y",
        outputName,
      ],
      -1,
      { signal }
    );

    throwIfAborted(signal);
    if (exitCode !== 0) {
      throw new Error(`Video compression stopped unexpectedly (code ${exitCode})`);
    }

    let rawOut = await ffmpeg.readFile(outputName, "binary", { signal });
    let outBytes =
      typeof rawOut === "string"
        ? new TextEncoder().encode(rawOut)
        : new Uint8Array(rawOut);

    // Automatic second-pass correction if container/CRF variance exceeded cap
    // (skip redundant full re-encode on huge files if already within 10% of target)
    const needsSecondPass =
      outBytes.byteLength > options.targetBytes &&
      outBytes.byteLength > 250 * 1024 &&
      (file.size <= LARGE_SINGLE_PASS_BYTES ||
        outBytes.byteLength > options.targetBytes * 1.1);

    if (needsSecondPass) {
      throwIfAborted(signal);
      emitProgress(76, "Fine-tuning size to fit under your target...", true);
      passOffset = 78;
      passSpan = 18;
      const ratio = options.targetBytes / outBytes.byteLength;
      const adjustedTarget = Math.max(
        180 * 1024,
        Math.floor(options.targetBytes * Math.min(0.86, ratio * 0.92))
      );
      activePlan = planVideoCompression({
        durationSeconds: metadata.durationSeconds,
        originalBytes: file.size,
        targetBytes: adjustedTarget,
        width: metadata.width,
        height: metadata.height,
        muteAudio: options.muteAudio,
        maxThreads,
      });
      exitCode = await ffmpeg.exec(
        [
          "-threads",
          String(maxThreads),
          "-i",
          inputPath,
          ...activePlan.ffmpegVideoArgs,
          "-y",
          outputName,
        ],
        -1,
        { signal }
      );
      throwIfAborted(signal);
      if (exitCode === 0) {
        const secondOut = await ffmpeg.readFile(outputName, "binary", { signal });
        const secondBytes =
          typeof secondOut === "string"
            ? new TextEncoder().encode(secondOut)
            : new Uint8Array(secondOut);
        if (secondBytes.byteLength < outBytes.byteLength) {
          outBytes = secondBytes;
        }
      }
    }

    if (outBytes.byteLength > options.targetBytes) {
      warnings.push(
        "This clip is already as small as it can go without looking blurry. Try muting sound or picking a larger target."
      );
    }

    const bufferCopy = new Uint8Array(outBytes.byteLength);
    bufferCopy.set(outBytes);
    const blob = new Blob([bufferCopy.buffer], { type: "video/mp4" });
    emitProgress(100, "Done — nothing uploaded", true);

    return {
      blob,
      outputSize: blob.size,
      engineUsed: mode,
      plan: activePlan,
      metadata,
      warnings,
    };
  } catch (err) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    activeProgressHandler = null;
    if (!signal?.aborted) {
      if (mountedWorkerFs) {
        await ffmpeg.unmount?.(mountDir).catch(() => false);
        await ffmpeg.deleteDir?.(mountDir).catch(() => false);
      } else {
        await ffmpeg.deleteFile(inputPath).catch(() => false);
      }
      await ffmpeg.deleteFile(outputName).catch(() => false);
    }
  }
}

async function compressVideoWithBrowserNative(
  file: File,
  metadata: VideoMetadata,
  options: VideoCompressOptions,
  emitProgress: (percent: number, stage: string, force?: boolean) => void
): Promise<VideoCompressResult> {
  const signal = options.signal;
  throwIfAborted(signal);

  if (file.size > MAX_BROWSER_FALLBACK_BYTES) {
    throw new Error(
      "Large videos over 100 MB require the background WebAssembly engine, which couldn't load. Check your connection once so your browser can cache it, then try again."
    );
  }

  if (typeof MediaRecorder === "undefined" || typeof document === "undefined") {
    throw new Error("Browser video encoding is unavailable in this environment.");
  }

  const plan = planVideoCompression({
    durationSeconds: metadata.durationSeconds,
    originalBytes: file.size,
    targetBytes: options.targetBytes,
    width: metadata.width,
    height: metadata.height,
    muteAudio: options.muteAudio,
  });
  options.onPlanReady?.(plan, metadata);

  // Cap fallback height to 720p and FPS to 20 so the main thread stays responsive
  const safeMaxHeight = Math.min(plan.maxHeight ?? 720, 720);
  const scaleFactor =
    metadata.height > safeMaxHeight ? safeMaxHeight / metadata.height : 1;
  const outW = Math.max(2, Math.round((metadata.width * scaleFactor) / 2) * 2);
  const outH = Math.max(2, Math.round((metadata.height * scaleFactor) / 2) * 2);
  const safeFps = Math.min(20, plan.targetFps);
  const frameIntervalMs = Math.max(50, Math.round(1000 / safeFps));

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");

  const video = document.createElement("video");
  const srcUrl = URL.createObjectURL(file);
  video.src = srcUrl;
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.muted = true;

  let stream: MediaStream | null = null;
  let drawTimer: ReturnType<typeof setTimeout> | null = null;
  let recorder: MediaRecorder | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(createAbortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      video.onloadeddata = () => {
        cleanup();
        resolve();
      };
      video.onerror = () => {
        cleanup();
        reject(new Error("Could not read this video file"));
      };
    });

    throwIfAborted(signal);
    stream = canvas.captureStream(safeFps);
    const mimeCandidates = [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    const mimeType =
      mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? "video/webm";

    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: plan.videoKbps * 1000,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const finished = new Promise<Blob>((resolve, reject) => {
      recorder!.onstop = () =>
        resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
      recorder!.onerror = () =>
        reject(new Error("Browser video recording failed"));
    });

    const scheduleFrame = () => {
      if (signal?.aborted || video.paused || video.ended) return;
      ctx.drawImage(video, 0, 0, outW, outH);
      const pct = Math.min(
        96,
        Math.round(
          20 + (video.currentTime / Math.max(1, metadata.durationSeconds)) * 75
        )
      );
      emitProgress(pct, "Shrinking video with your browser...");
      drawTimer = setTimeout(scheduleFrame, frameIntervalMs);
    };

    recorder.start(500);
    await video.play();
    scheduleFrame();

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(createAbortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      video.onended = () => {
        cleanup();
        resolve();
      };
      video.onerror = () => {
        cleanup();
        reject(new Error("Video playback interrupted"));
      };
    });

    if (drawTimer !== null) {
      clearTimeout(drawTimer);
      drawTimer = null;
    }
    throwIfAborted(signal);
    ctx.drawImage(video, 0, 0, outW, outH);
    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    const blob = await finished;

    emitProgress(100, "Done — nothing uploaded", true);
    return {
      blob,
      outputSize: blob.size,
      engineUsed: "browser-native",
      plan,
      metadata,
      warnings: [
        "Used your browser's built-in video tool while the WebAssembly tool was unavailable.",
      ],
    };
  } finally {
    if (drawTimer !== null) {
      clearTimeout(drawTimer);
    }
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        // Ignore stop errors during abort cleanup
      }
    }
    stream?.getTracks().forEach((track) => track.stop());
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(srcUrl);
  }
}

export async function compressVideoLocally(
  file: File,
  options: VideoCompressOptions
): Promise<VideoCompressResult> {
  const emitProgress = createThrottledProgress(options.onProgress, 250);
  throwIfAborted(options.signal);
  emitProgress(4, "Checking video size and length...", true);
  const metadata = await probeVideoMetadata(file, options.signal);

  try {
    return await compressWithFfmpegWasm(file, metadata, options, emitProgress);
  } catch (wasmErr) {
    if (isAbortError(wasmErr) || options.signal?.aborted) {
      throw createAbortError();
    }
    // Graceful fallback if offline before Wasm was cached or network blocked CDN
    try {
      emitProgress(
        14,
        "Switching to your browser's built-in video tool...",
        true
      );
      return await compressVideoWithBrowserNative(
        file,
        metadata,
        options,
        emitProgress
      );
    } catch (fallbackErr) {
      if (isAbortError(fallbackErr) || options.signal?.aborted) {
        throw createAbortError();
      }
      const reason =
        fallbackErr instanceof Error &&
        fallbackErr.message.includes("100 MB")
          ? fallbackErr.message
          : wasmErr instanceof Error
            ? wasmErr.message
            : "Video compression failed";
      throw new Error(reason);
    }
  }
}
