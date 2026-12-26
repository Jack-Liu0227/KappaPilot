import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { TaskCalendarFilter } from "./TaskCalendarFilter";

describe("TaskCalendarFilter", () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalInnerWidth });
    vi.restoreAllMocks();
  });

  it("renders a centered modal sheet on narrow mobile viewports", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });

    render(
      <TaskCalendarFilter
        tasks={[]}
        selectedDate=""
        range="7d"
        onSelectDate={() => {}}
        onSelectRange={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Calendar filter" }));
    const dialog = screen.getByRole("dialog", { name: "Calendar filter" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.className).toContain("fixed");
    expect(dialog.className).toContain("inset-x-3");
    expect(dialog.style.left).toBe("");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Calendar filter" })).not.toBeInTheDocument();
  });

  it("right-aligns the popover on wide desktop toolbars without clipping", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 1140,
      y: 120,
      left: 1140,
      top: 120,
      right: 1228,
      bottom: 156,
      width: 88,
      height: 36,
      toJSON: () => ({}),
    });

    render(
      <TaskCalendarFilter
        tasks={[]}
        selectedDate=""
        range="7d"
        onSelectDate={() => {}}
        onSelectRange={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Calendar filter" }));
    const dialog = screen.getByRole("dialog", { name: "Calendar filter" });
    expect(dialog.style.left).toBe("-200px");
  });
});
