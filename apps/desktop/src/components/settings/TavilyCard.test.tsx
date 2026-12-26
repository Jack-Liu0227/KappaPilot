import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TavilyCard } from "./TavilyCard";

const api = vi.hoisted(() => ({
  web: false,
  status: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  setEnabled: vi.fn(),
  test: vi.fn(),
}));

vi.mock("@/lib/tauri", () => ({ isTauri: true }));
vi.mock("@/lib/webMode", () => ({ get isGatewayWeb() { return api.web; } }));
vi.mock("@/lib/tavily", async (original) => ({
  ...(await original<typeof import("@/lib/tavily")>()),
  tavilyStatus: api.status,
  setTavilyKey: api.save,
  deleteTavilyKey: api.remove,
  setTavilyEnabled: api.setEnabled,
  tavilyTest: api.test,
}));

beforeEach(() => {
  api.web = false;
  api.status.mockReset().mockResolvedValue({ configured: false });
  api.save.mockReset().mockResolvedValue({ configured: true });
  api.remove.mockReset().mockResolvedValue({ configured: false });
  api.setEnabled.mockReset().mockImplementation(async (enabled: boolean) => ({ configured: true, ...(enabled ? {} : { enabled: false }) }));
  api.test.mockReset().mockResolvedValue({ resultCount: 1 });
});

describe("TavilyCard", () => {
  it("keeps the key masked, saves to credential store, and tests search", async () => {
    render(<TavilyCard />);
    expect(await screen.findByText(/Optional: no Tavily API key is configured/i)).toBeInTheDocument();
    const input = screen.getByLabelText("Tavily API key");
    expect(input).toHaveAttribute("type", "password");
    await userEvent.type(input, "tvly-test-key");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(api.save).toHaveBeenCalledWith("tvly-test-key");
    expect(input).toHaveValue("");
    expect(await screen.findByText("Key saved.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Test saved key" }));
    expect(api.test).toHaveBeenCalledWith("lattice thermal conductivity");
    expect(await screen.findByText(/Tavily search succeeded/)).toBeInTheDocument();
  });

  it("allows disabling and removing the saved key", async () => {
    api.status.mockResolvedValue({ configured: true });
    render(<TavilyCard />);
    await screen.findByText(/A Tavily API key is saved/);
    await userEvent.click(screen.getByRole("switch", { name: "Enable Tavily" }));
    expect(api.setEnabled).toHaveBeenCalledWith(false);
    expect(await screen.findByText(/Tavily is disabled/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    expect(api.remove).toHaveBeenCalledOnce();
  });

  it("hides controls in gateway web mode", async () => {
    api.web = true;
    const { container } = render(<TavilyCard />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
