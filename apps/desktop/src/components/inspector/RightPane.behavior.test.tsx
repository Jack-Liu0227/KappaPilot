import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@/lib/store";
import { RightPane } from "./RightPane";

function resize(width: number) {
  act(() => { window.innerWidth = width; window.dispatchEvent(new Event("resize")); });
}
beforeEach(() => {
  window.innerWidth = 1440;
  useUiStore.setState({ inspectorWidth: 560, tasksPaneWidth: 400, inspectorMaximized: null });
});
afterEach(() => { cleanup(); window.innerWidth = 1024; });

describe("preview panel resizing", () => {
  it("keeps unsaved input mounted across maximize, restore and phone layouts", () => {
    render(<RightPane paneId="preview" onClose={vi.fn()}><input aria-label="Draft" defaultValue="" /></RightPane>);
    const draft = screen.getByRole("textbox", { name: "Draft" });
    fireEvent.change(draft, { target: { value: "Unsaved coordinate" } });
    act(() => useUiStore.getState().setInspectorMaximized("preview"));
    expect(screen.getByRole("textbox")).toBe(draft);
    act(() => useUiStore.getState().setInspectorMaximized(null));
    resize(390);
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBe(draft);
    expect(draft).toHaveValue("Unsaved coordinate");
    resize(1440);
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBe(draft);
  });

  it("supports keyboard width changes, persists them and clamps on smaller windows", () => {
    render(<RightPane paneId="preview" onClose={vi.fn()}><div /></RightPane>);
    const separator = screen.getByRole("separator", { name: "Resize preview panel" });
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator).toHaveAttribute("aria-valuenow", "576");
    expect(useUiStore.getState().inspectorWidth).toBe(576);
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator).toHaveAttribute("aria-valuenow", "960");
    resize(900);
    expect(separator).toHaveAttribute("aria-valuenow", "630");
    fireEvent.keyDown(separator, { key: "Home" });
    expect(separator).toHaveAttribute("aria-valuenow", "360");
  });

  it("gives Tasks a separate preferred width", () => {
    render(<RightPane paneId="tasks" tasks onClose={vi.fn()}><div /></RightPane>);
    const separator = screen.getByRole("separator", { name: "Resize tasks panel" });
    expect(separator).toHaveAttribute("aria-valuenow", "400");
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator).toHaveAttribute("aria-valuenow", "416");
    expect(useUiStore.getState().inspectorWidth).toBe(560);
    expect(localStorage.getItem("ai4s.tasksPane.width")).toBe("416");
    localStorage.removeItem("ai4s.tasksPane.width");
  });
});
