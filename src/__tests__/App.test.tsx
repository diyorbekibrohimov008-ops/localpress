import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "../App";

describe("LocalPress App UI", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows plain-English intro, 3 simple presets, and syncs custom size slider", () => {
    render(<App />);

    expect(
      screen.getByText(
        /Shrink videos and PDFs right on your computer — nothing is uploaded\. 100% free\./i
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/1\. Pick a target/i)).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /Discord/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Email/i })).toBeInTheDocument();
    const webBtn = screen.getByRole("button", { name: /Web/i });
    fireEvent.click(webBtn);

    fireEvent.click(screen.getByRole("button", { name: /Custom size/i }));
    const slider = screen.getByLabelText(/Target file size/i) as HTMLInputElement;
    expect(slider.value).toBe("2");
    expect(screen.getByText(/Under 2\.0 MB/i)).toBeInTheDocument();
  });

  it("handles unsupported files safely and unlocks batch queue + ZIP export 100% free", async () => {
    render(<App />);

    const input = screen.getByTestId("file-input") as HTMLInputElement;
    const badFile = new File(["mz"], "virus.exe", {
      type: "application/x-msdownload",
    });
    fireEvent.change(input, { target: { files: [badFile] } });
    expect(screen.getByRole("alert")).toHaveTextContent(/Unsupported file format/i);

    const f1 = new File(["%PDF-1.4\n%%EOF"], "one.pdf", {
      type: "application/pdf",
    });
    const f2 = new File(["%PDF-1.4\n%%EOF"], "two.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(input, { target: { files: [f1, f2] } });

    expect(screen.queryByText(/\$15/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Unlock Batch/i)).not.toBeInTheDocument();

    const shrinkAllBtn = screen.getByRole("button", { name: /Shrink all \(2\)/i });
    expect(shrinkAllBtn).toBeInTheDocument();

    fireEvent.click(shrinkAllBtn);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Download all as ZIP \(2\)/i })
      ).toBeInTheDocument();
    });
  });

  it("opens How it works & privacy drawer showing 0 B uploaded and 100% Free comparison", () => {
    render(<App />);

    fireEvent.click(
      screen.getByRole("button", { name: /How it works & privacy/i })
    );
    expect(
      screen.getByRole("heading", { name: /How it works & privacy/i })
    ).toBeInTheDocument();
    expect(screen.getByTestId("bytes-uploaded")).toHaveTextContent(/^0 B$/);
    expect(screen.getByText(/^100% Free$/)).toBeInTheDocument();
    expect(screen.getByText(/Clideo/i)).toBeInTheDocument();
    expect(screen.getByText(/CompressX/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("heading", { name: /How it works & privacy/i })
    ).not.toBeInTheDocument();
  });
});
