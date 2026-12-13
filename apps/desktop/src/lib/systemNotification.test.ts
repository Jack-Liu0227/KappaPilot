import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyPermissionRequest, notifyTurnComplete } from "./systemNotification";

const notificationPlugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => "granted"),
  sendNotification: vi.fn(),
}));
const platform = vi.hoisted(() => ({ isTauri: true }));

vi.mock("@tauri-apps/plugin-notification", () => notificationPlugin);
vi.mock("./tauri", () => ({ get isTauri() { return platform.isTauri; } }));

describe("notifyPermissionRequest", () => {
  afterEach(() => {
    vi.clearAllMocks();
    platform.isTauri = true;
    notificationPlugin.isPermissionGranted.mockResolvedValue(true);
    notificationPlugin.requestPermission.mockResolvedValue("granted");
  });

  it("skips the native plugin in a browser", async () => {
    platform.isTauri = false;

    await expect(notifyPermissionRequest({ action: "shell", resources: [] })).resolves.toBe(false);
    await expect(notifyTurnComplete({ title: "Turn complete", body: "Conversation" })).resolves.toBe(false);
    expect(notificationPlugin.isPermissionGranted).not.toHaveBeenCalled();
    expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
  });

  it("sends a native Tauri notification when permission is already granted", async () => {
    await expect(
      notifyPermissionRequest({ action: "bash", resources: ["npm install"] }),
    ).resolves.toBe(true);

    expect(notificationPlugin.requestPermission).not.toHaveBeenCalled();
    expect(notificationPlugin.sendNotification).toHaveBeenCalledWith({
      title: "KappaPilot needs your approval",
      body: "bash\nnpm install",
    });
  });

  it("requests native notification permission before sending", async () => {
    notificationPlugin.isPermissionGranted.mockResolvedValue(false);
    notificationPlugin.requestPermission.mockResolvedValue("granted");

    await expect(
      notifyPermissionRequest({ action: "webfetch", resources: ["https://example.com"] }),
    ).resolves.toBe(true);

    expect(notificationPlugin.requestPermission).toHaveBeenCalledTimes(1);
    expect(notificationPlugin.sendNotification).toHaveBeenCalledWith({
      title: "KappaPilot needs your approval",
      body: "webfetch\nhttps://example.com",
    });
  });

  it("does not notify when native notification permission is denied", async () => {
    notificationPlugin.isPermissionGranted.mockResolvedValue(false);
    notificationPlugin.requestPermission.mockResolvedValue("denied");

    await expect(
      notifyPermissionRequest({ action: "bash", resources: ["rm -rf build/"] }),
    ).resolves.toBe(false);

    expect(notificationPlugin.sendNotification).not.toHaveBeenCalled();
  });
});
