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

  it("keeps the calendar popover inside the left edge on narrow mobile viewports", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 12,
      y: 120,
      left: 12,
      top: 120,
      right: 100,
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
    expect(dialog.style.left).toBe("0px");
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
