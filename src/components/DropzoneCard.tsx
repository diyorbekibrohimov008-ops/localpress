import { useRef, useState } from "react";
import { UploadCloud } from "lucide-react";

interface DropzoneCardProps {
  onFilesSelected: (files: File[]) => void;
  onGenerateSamplePdf: () => void;
  onGenerateSampleVideo: () => void;
  sampleBusy: "pdf" | "video" | null;
}

export function DropzoneCard({
  onFilesSelected,
  onGenerateSamplePdf,
  onGenerateSampleVideo,
  sampleBusy,
}: DropzoneCardProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFilesSelected(Array.from(fileList));
  };

  return (
    <section
      aria-label="Drop files to shrink"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handleFiles(e.dataTransfer.files);
      }}
      className={`rounded-3xl border-2 border-dashed px-6 py-11 text-center transition sm:px-10 sm:py-14 ${
        dragging
          ? "border-teal-400 bg-teal-500/10 shadow-2xl shadow-teal-500/10"
          : "border-slate-700/80 bg-slate-900/55 hover:border-slate-600"
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept="video/*,.mp4,.mov,.webm,.mkv,.avi,.m4v,.pdf,application/pdf,image/*"
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = "";
        }}
        data-testid="file-input"
      />

      <div className="mx-auto flex max-w-md flex-col items-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-500/15 text-teal-300">
          <UploadCloud className="h-7 w-7" />
        </div>

        <h2 className="text-lg font-semibold text-white sm:text-xl">
          Drop your videos, PDFs, or images here
        </h2>
        <p className="mt-1.5 text-sm text-slate-400">
          Add one file or a whole batch — everything stays on your computer.
        </p>

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="mt-6 rounded-xl bg-teal-400 px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-teal-500/20 transition hover:bg-teal-300"
        >
          Choose files
        </button>

        <p className="mt-4 text-xs text-slate-500">
          Supports MP4, MOV, WebM, PDF, JPG, PNG, and WebP
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-400">
          <span>Want to test it first?</span>
          <button
            type="button"
            onClick={onGenerateSamplePdf}
            disabled={sampleBusy !== null}
            className="font-medium text-teal-300 underline decoration-teal-500/40 underline-offset-4 transition hover:text-teal-200 disabled:opacity-50"
          >
            {sampleBusy === "pdf" ? "Making sample PDF..." : "Try sample PDF"}
          </button>
          <span className="text-slate-600">&middot;</span>
          <button
            type="button"
            onClick={onGenerateSampleVideo}
            disabled={sampleBusy !== null}
            className="font-medium text-teal-300 underline decoration-teal-500/40 underline-offset-4 transition hover:text-teal-200 disabled:opacity-50"
          >
            {sampleBusy === "video"
              ? "Making sample video..."
              : "Try sample video"}
          </button>
        </div>
      </div>
    </section>
  );
}
