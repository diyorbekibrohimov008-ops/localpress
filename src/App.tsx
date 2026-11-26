import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ShieldCheck, Zap } from "lucide-react";
import { DropzoneCard } from "./components/DropzoneCard";
import { JobQueueList } from "./components/JobQueueList";
import { PresetSelector } from "./components/PresetSelector";
import { PrivacyAuditDrawer } from "./components/PrivacyAuditDrawer";
import { compressImageLocally } from "./lib/imageEngine";
import { compressPdfLocally } from "./lib/pdfEngine";
import {
  buildCompressedFilename,
  DESTINATION_PRESETS,
  detectFileKind,
  formatBytes,
  getSafeTargetBytes,
} from "./lib/presets";
import {
  getInitialPrivacyMetrics,
  installZeroUploadAudit,
} from "./lib/privacyGuard";
import {
  generateSampleLegalPdf,
  generateSampleTestVideo,
} from "./lib/sampleFiles";
import {
  compressVideoLocally,
  isAbortError,
  terminateActiveFfmpeg,
} from "./lib/videoEngine";
import { createZipBlobFromBlobs } from "./lib/zipWriter";
import type {
  CompressionJob,
  PresetId,
  PrivacyMetrics,
} from "./types/compression";

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default function App() {
  const [selectedPreset, setSelectedPreset] = useState<PresetId>("discord");
  const [customMB, setCustomMB] = useState<number>(25);
  const [muteAudio, setMuteAudio] = useState<boolean>(false);
  const [jobs, setJobs] = useState<CompressionJob[]>([]);
  const [privacyMetrics, setPrivacyMetrics] = useState<PrivacyMetrics>(() =>
    getInitialPrivacyMetrics()
  );
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [sampleBusy, setSampleBusy] = useState<"pdf" | "video" | null>(null);

  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const batchCancelledRef = useRef(false);

  const activeTargetMB = useMemo(() => {
    if (selectedPreset === "custom") return customMB;
    return (
      DESTINATION_PRESETS.find((p) => p.id === selectedPreset)?.targetMB ??
      customMB
    );
  }, [selectedPreset, customMB]);

  const isProcessing = jobs.some(
    (j) => j.status === "probing" || j.status === "compressing"
  );

  useEffect(() => {
    const cleanupAudit = installZeroUploadAudit();
    const handleUnload = () => {
      batchCancelledRef.current = true;
      for (const controller of abortControllersRef.current.values()) {
        controller.abort();
      }
      abortControllersRef.current.clear();
      terminateActiveFfmpeg();
    };
    window.addEventListener("pagehide", handleUnload);
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      window.removeEventListener("beforeunload", handleUnload);
      handleUnload();
      cleanupAudit();
    };
  }, []);

  const updateJob = useCallback(
    (id: string, patch: Partial<CompressionJob>) => {
      setJobs((prev) =>
        prev.map((j) => (j.id === id ? { ...j, ...patch } : j))
      );
    },
    []
  );

  const handleSelectPreset = (id: Exclude<PresetId, "custom">) => {
    const preset = DESTINATION_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setSelectedPreset(id);
    setCustomMB(preset.targetMB);
    setJobs((prev) =>
      prev.map((j) =>
        j.status === "queued" ? { ...j, targetMB: preset.targetMB } : j
      )
    );
  };

  const handleChangeCustomMB = (mb: number) => {
    setSelectedPreset("custom");
    setCustomMB(mb);
    setJobs((prev) =>
      prev.map((j) => (j.status === "queued" ? { ...j, targetMB: mb } : j))
    );
  };

  const enqueueFiles = useCallback(
    (incoming: File[], overrideTargetMB?: number) => {
      setBannerError(null);
      const effectiveMB = overrideTargetMB ?? activeTargetMB;
      const accepted: CompressionJob[] = [];
      const rejected: string[] = [];

      for (const file of incoming) {
        const kind = detectFileKind(file);
        if (!kind) {
          rejected.push(file.name);
          continue;
        }
        accepted.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          kind,
          originalSize: file.size,
          targetMB: effectiveMB,
          status: "queued",
          progress: 0,
          stageLabel: "Ready on your device",
        });
      }

      if (rejected.length > 0) {
        setBannerError(
          `Unsupported file format skipped: ${rejected.join(", ")}. Try MP4, MOV, WebM, PDF, JPG, PNG, or WebP.`
        );
      }

      if (accepted.length > 0) {
        setJobs((prev) => [...prev, ...accepted]);
      }
    },
    [activeTargetMB]
  );

  const executeJob = useCallback(
    async (jobId: string, overrideMB?: number) => {
      const targetJob = jobsRef.current.find((j) => j.id === jobId);
      if (!targetJob) return;

      const effectiveMB = overrideMB ?? targetJob.targetMB;
      const presetForTarget: PresetId =
        selectedPreset !== "custom" &&
        DESTINATION_PRESETS.find((p) => p.id === selectedPreset)?.targetMB ===
          effectiveMB
          ? selectedPreset
          : "custom";

      const targetBytes = getSafeTargetBytes(presetForTarget, effectiveMB);
      const startedAt = performance.now();
      const controller = new AbortController();
      abortControllersRef.current.set(jobId, controller);

      updateJob(jobId, {
        status: "compressing",
        targetMB: effectiveMB,
        progress: 5,
        stageLabel: "Starting on your device...",
        error: undefined,
        warnings: undefined,
      });

      try {
        if (targetJob.kind === "pdf") {
          const result = await compressPdfLocally(targetJob.file, {
            targetBytes,
            onProgress: (pct, stage) =>
              updateJob(jobId, { progress: pct, stageLabel: stage }),
          });
          if (controller.signal.aborted) return;
          const elapsed = performance.now() - startedAt;
          updateJob(jobId, {
            status: "done",
            progress: 100,
            stageLabel: "Done",
            outputBlob: result.blob,
            outputSize: result.outputSize,
            outputName: buildCompressedFilename(targetJob.file.name, "pdf"),
            durationMs: elapsed,
            engineUsed: result.engineUsed,
            textPreserved: result.textPreserved,
            qualityNote:
              result.imagesRecompressed > 0
                ? `${result.imagesRecompressed} embedded image(s) shrunk`
                : undefined,
            warnings: result.warnings,
          });
          setPrivacyMetrics((m) => ({
            ...m,
            jobsCompletedLocally: m.jobsCompletedLocally + 1,
            totalBytesSaved:
              m.totalBytesSaved +
              Math.max(0, targetJob.originalSize - result.outputSize),
          }));
        } else if (targetJob.kind === "image") {
          const result = await compressImageLocally(targetJob.file, {
            targetBytes,
            onProgress: (pct, stage) =>
              updateJob(jobId, { progress: pct, stageLabel: stage }),
          });
          if (controller.signal.aborted) return;
          const elapsed = performance.now() - startedAt;
          updateJob(jobId, {
            status: "done",
            progress: 100,
            stageLabel: "Done",
            outputBlob: result.blob,
            outputSize: result.outputSize,
            outputName: buildCompressedFilename(targetJob.file.name, "image"),
            durationMs: elapsed,
            engineUsed: result.engineUsed,
            warnings: result.warnings,
          });
          setPrivacyMetrics((m) => ({
            ...m,
            jobsCompletedLocally: m.jobsCompletedLocally + 1,
            totalBytesSaved:
              m.totalBytesSaved +
              Math.max(0, targetJob.originalSize - result.outputSize),
          }));
        } else {
          const result = await compressVideoLocally(targetJob.file, {
            targetBytes,
            muteAudio,
            signal: controller.signal,
            onProgress: (pct, stage) =>
              updateJob(jobId, { progress: pct, stageLabel: stage }),
          });
          if (controller.signal.aborted) return;
          const elapsed = performance.now() - startedAt;
          updateJob(jobId, {
            status: "done",
            progress: 100,
            stageLabel: "Done",
            outputBlob: result.blob,
            outputSize: result.outputSize,
            outputName: buildCompressedFilename(
              targetJob.file.name,
              "video",
              result.blob.type
            ),
            durationMs: elapsed,
            engineUsed: result.engineUsed,
            qualityNote: result.plan.qualitySummary,
            warnings: result.warnings,
          });
          setPrivacyMetrics((m) => ({
            ...m,
            wasmRuntimeCached:
              result.engineUsed === "ffmpeg-mt" ||
              result.engineUsed === "ffmpeg-st",
            jobsCompletedLocally: m.jobsCompletedLocally + 1,
            totalBytesSaved:
              m.totalBytesSaved +
              Math.max(0, targetJob.originalSize - result.outputSize),
          }));
        }
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) {
          updateJob(jobId, {
            status: "queued",
            progress: 0,
            stageLabel: "Stopped — ready to try again",
            error: undefined,
          });
          return;
        }
        updateJob(jobId, {
          status: "error",
          progress: 0,
          stageLabel: "Could not shrink file",
          error:
            err instanceof Error
              ? err.message
              : "Something went wrong while shrinking this file.",
        });
      } finally {
        abortControllersRef.current.delete(jobId);
      }
    },
    [muteAudio, selectedPreset, updateJob]
  );

  const handleCancelJob = useCallback(
    (jobId: string) => {
      batchCancelledRef.current = true;
      const controller = abortControllersRef.current.get(jobId);
      if (controller) {
        controller.abort();
        abortControllersRef.current.delete(jobId);
      }
      terminateActiveFfmpeg();
      updateJob(jobId, {
        status: "queued",
        progress: 0,
        stageLabel: "Stopped — ready to try again",
        error: undefined,
      });
    },
    [updateJob]
  );

  const handleRunBatch = async () => {
    batchCancelledRef.current = false;
    const queuedIds = jobsRef.current
      .filter((j) => j.status === "queued")
      .map((j) => j.id);
    for (const id of queuedIds) {
      if (batchCancelledRef.current) break;
      await executeJob(id);
    }
  };

  const handleDownloadZip = async () => {
    const doneFiles = jobsRef.current
      .filter((j) => j.status === "done" && j.outputBlob)
      .map((j) => ({
        name: j.outputName ?? buildCompressedFilename(j.file.name, j.kind),
        blob: j.outputBlob as Blob,
      }));
    if (doneFiles.length === 0) return;
    const zipBlob = await createZipBlobFromBlobs(doneFiles);
    triggerBlobDownload(zipBlob, `localpress-batch-${doneFiles.length}.zip`);
  };

  const handleGenerateSamplePdf = async () => {
    setSampleBusy("pdf");
    setBannerError(null);
    try {
      const pdfFile = await generateSampleLegalPdf();
      setSelectedPreset("web");
      setCustomMB(2);
      enqueueFiles([pdfFile], 2);
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Could not make sample PDF"
      );
    } finally {
      setSampleBusy(null);
    }
  };

  const handleGenerateSampleVideo = async () => {
    setSampleBusy("video");
    setBannerError(null);
    try {
      const videoFile = await generateSampleTestVideo();
      setSelectedPreset("web");
      setCustomMB(2);
      enqueueFiles([videoFile], 2);
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : "Could not make sample video"
      );
    } finally {
      setSampleBusy(null);
    }
  };

  const referenceOriginalBytes =
    jobs[jobs.length - 1]?.originalSize ?? 45 * 1024 * 1024;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Subtle studio stage glow */}
      <div className="pointer-events-none fixed inset-x-0 top-0 h-80 bg-gradient-to-b from-teal-500/10 via-sky-500/5 to-transparent" />

      <header className="relative border-b border-slate-900/80">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-teal-400 to-sky-400 text-slate-950 shadow-md shadow-teal-500/20">
              <Zap className="h-4 w-4" />
            </div>
            <span className="font-display text-base font-bold tracking-tight text-white">
              LocalPress
            </span>
          </div>

          <button
            type="button"
            onClick={() => setPrivacyOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-slate-900/80 px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-teal-500/40 hover:text-teal-200"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>How it works &amp; privacy</span>
          </button>
        </div>
      </header>

      <main className="relative mx-auto max-w-2xl space-y-6 px-4 py-10 sm:px-6 sm:py-14">
        <div className="text-center">
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Shrink files to fit anywhere.
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-base text-slate-300">
            Shrink videos and PDFs right on your computer — nothing is uploaded. 100% free.
          </p>
          <p className="mt-4 text-xs text-slate-400">
            1. Pick a target &nbsp;&rarr;&nbsp; 2. Drop files &nbsp;&rarr;&nbsp; 3. Download
          </p>
        </div>

        {bannerError && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            {bannerError}
          </div>
        )}

        <div className="space-y-5">
          <PresetSelector
            selectedPreset={selectedPreset}
            customMB={customMB}
            muteAudio={muteAudio}
            referenceOriginalBytes={referenceOriginalBytes}
            onSelectPreset={handleSelectPreset}
            onChangeCustomMB={handleChangeCustomMB}
            onToggleMuteAudio={setMuteAudio}
          />

          <DropzoneCard
            onFilesSelected={(files) => enqueueFiles(files)}
            onGenerateSamplePdf={handleGenerateSamplePdf}
            onGenerateSampleVideo={handleGenerateSampleVideo}
            sampleBusy={sampleBusy}
          />
        </div>

        <JobQueueList
          jobs={jobs}
          activeTargetMB={activeTargetMB}
          isProcessing={isProcessing}
          onStartSingle={(id) => void executeJob(id)}
          onCancelJob={handleCancelJob}
          onRunBatch={() => void handleRunBatch()}
          onDownloadOne={(job) => {
            if (job.outputBlob) {
              triggerBlobDownload(
                job.outputBlob,
                job.outputName ?? buildCompressedFilename(job.file.name, job.kind)
              );
            }
          }}
          onDownloadZip={() => void handleDownloadZip()}
          onRemoveJob={(id) =>
            setJobs((prev) => prev.filter((j) => j.id !== id))
          }
          onRecompressWithTarget={(id) => void executeJob(id, activeTargetMB)}
        />

        <footer className="pt-4 text-center text-xs text-slate-500">
          Files stay on your computer &bull; Unlimited batch &amp; ZIP export &bull; 100% free forever
        </footer>
      </main>

      <PrivacyAuditDrawer
        open={privacyOpen}
        metrics={{
          ...privacyMetrics,
          totalBytesSaved:
            privacyMetrics.totalBytesSaved ||
            jobs.reduce(
              (acc, j) =>
                j.outputSize !== undefined
                  ? acc + Math.max(0, j.originalSize - j.outputSize)
                  : acc,
              0
            ),
        }}
        onClose={() => setPrivacyOpen(false)}
      />

      {/* Hidden quick telemetry helper for automated tests */}
      <div className="sr-only" data-testid="saved-total">
        {formatBytes(privacyMetrics.totalBytesSaved)}
      </div>
    </div>
  );
}
