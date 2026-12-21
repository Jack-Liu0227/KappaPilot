import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderAt } from "@/test/render";
import { useUiStore } from "@/lib/store";
import { Composer } from "./Composer";
import { ThermalStarters } from "@/extensions/thermal-transport/Starters";

// COPYCAT RULE: useUiStore is module-global; reset the locale after each test
// so this suite never bleeds a non-English locale into other test files.
afterEach(() => useUiStore.getState().setLocale("en"));

describe("Composer strings (i18n)", () => {
  it("renders the default placeholder and the approval-mode switch in English", () => {
    render(<Composer onSend={() => {}} approvalMode="approve" onApprovalModeChange={() => {}} />);
    expect(screen.getByPlaceholderText("Ask anything")).toBeInTheDocument();
    expect(screen.getByLabelText("Approval mode")).toHaveTextContent("Approve for me");
  });
});

describe("Thermal extension strings (i18n)", () => {
  it("renders the welcome copy and a starter card's title/description in English", () => {
    render(<ThermalStarters onPick={() => {}} />);
    expect(screen.getByText("What thermal transport question are you studying?")).toBeInTheDocument();
    expect(screen.getByText("Run inverse design & experiments (300 K)")).toBeInTheDocument();
    expect(
      screen.getByText("4-stage cycle: generate CIFs, relax & check phonons, screen with AI4Kappa at 300 K, and plan experiments."),
    ).toBeInTheDocument();
  });
});

describe("LiveSessionPage strings (i18n)", () => {
  it("renders the frontend-only card in English when Vite has no runtime", async () => {
    renderAt("/live");
    expect(await screen.findByText("Frontend preview")).toBeInTheDocument();
    expect(screen.getByText(/This page is running Vite by itself/)).toBeInTheDocument();
    expect(screen.getByText(/pnpm dev\s+\|\s+pnpm dev:web/)).toBeInTheDocument();
  });
});
