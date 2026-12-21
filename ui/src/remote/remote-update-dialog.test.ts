import { beforeEach, describe, expect, it, vi } from "vitest";
// JS is bundled by the same Vite entry used for the real remote client.
// @ts-expect-error the remote client is intentionally JavaScript
import { createRemoteUpdateDialog } from "./remote-update-dialog.js";

beforeEach(() => {
  document.body.replaceChildren();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
const status = {
  enabled: true,
  currentVersion: "1.0.0",
  availableVersion: "1.1.0",
  operation: "idle",
};
describe("Remote update dialog", () => {
  it("실시간으로 바뀌는 대상과 진행 수치를 표시하고 워크스페이스 이름을 문자로 처리한다", () => {
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install: vi.fn(),
      getCanInstall: () => true,
    });
    const progress = { stage: "handoff", completed: 1, total: 4 };
    const preparing = { ...status, operation: "preparing" };
    const line = () => document.querySelector(".lifecycle-step-detail");
    modal.update({
      ...preparing,
      preparation: {
        ...progress,
        activity: { action: "outputs", pane: { number: 5, workspace: "<b>Settings</b>" } },
      },
    });
    for (const text of ["Saving history", "pane 5", "<b>Settings</b>", "1/4", "25%"])
      expect(line()).toHaveTextContent(text);
    expect(line()?.querySelector("b")).toBeNull();
    modal.update({
      ...preparing,
      preparation: {
        ...progress,
        completed: 3,
        activity: { action: "outputs", pane: { number: 2, dock: "bottom" } },
      },
    });
    expect(line()).not.toHaveTextContent("pane 5");
    for (const text of ["pane 2", "Bottom Dock", "3/4", "75%"])
      expect(line()).toHaveTextContent(text);
    modal.update({ ...status, operation: "installing" });
    expect(line()).toHaveTextContent("Starting the installer");
    expect(line()).not.toHaveTextContent("pane");
    modal.destroy();
  });
  it("데몬 인계 진행률을 표시하고 설치까지 실제 인계 단계만 유지한다", () => {
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install: vi.fn(),
      getCanInstall: () => true,
    });
    modal.update({ ...status, operation: "downloading" });
    expect(document.body.textContent).not.toContain("Save restore information");
    modal.update({ ...status, operation: "preparing" });
    expect(document.querySelector(".is-active")).toHaveTextContent("Prepare update");
    const preparation = { stage: "handoff", completed: 1, total: 4 };
    modal.update({ ...status, operation: "preparing", preparation });
    expect(document.querySelector(".is-active")).toHaveTextContent("Prepare terminal handoff");
    expect(document.querySelector('[role="progressbar"]')).toHaveAttribute("aria-valuenow", "25");
    modal.update({ ...status, operation: "installing", preparation });
    expect(document.querySelectorAll(".lifecycle-step")).toHaveLength(3);
    expect(document.body.textContent).toContain("Prepare terminal handoff");
    expect(document.body.textContent).not.toContain("Save terminal history");
    expect(document.body.textContent).not.toContain("Skipped saving");
    modal.destroy();
  });
  it("says terminals keep running and never lists a cleanup step for an update", () => {
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install: vi.fn(),
      getCanInstall: () => true,
    });
    modal.update(status);
    modal.open();
    expect(document.body.textContent).toContain(
      "Terminal sessions managed by the daemon keep running",
    );
    modal.update({
      ...status,
      operation: "preparing",
      preparation: { stage: "caching", completed: 1, total: 2 },
    });
    expect(document.body.textContent).not.toContain("Clean up terminal tasks");
    expect(document.querySelectorAll(".lifecycle-step")).toHaveLength(4);
    modal.destroy();
  });
  it("does not mark skipped preparation as complete after a forced install", () => {
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install: vi.fn(),
      getCanInstall: () => true,
    });
    modal.update({ ...status, operation: "preparing", forceInstall: true });
    expect(document.body.textContent).toContain("Waiting for terminal input to finish");
    expect(document.body.textContent).not.toContain("Starting the installer");
    modal.update({ ...status, operation: "installing", forceInstall: true });
    expect(document.body.textContent).toContain("Starting the installer");
    expect(document.body.textContent).not.toContain("Save restore information");
    expect(document.body.textContent).not.toContain("Save terminal history");
    expect(document.body.textContent).toContain("Skipped saving restore information");
    expect(document.querySelectorAll(".is-done")).toHaveLength(1);
    modal.destroy();
  });
  it.each([true, false])("requires control (%s) for an explicit loss override", (control) => {
    const install = vi.fn();
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install,
      getCanInstall: () => control,
    });
    modal.update({ ...status, canForceInstall: true, lastError: "Cannot identify pane 2" });
    modal.open();
    expect(document.body.textContent).toContain("Unsaved work");
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Accept loss and update",
    )!;
    expect(button).toBeDefined();
    expect(button.disabled).toBe(!control);
    button.click();
    if (control) expect(install).toHaveBeenCalledWith(true);
    else expect(install).not.toHaveBeenCalled();
    modal.destroy();
  });
  it("labels the connected PC update clearly and requires control before install", () => {
    const install = vi.fn();
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install,
      getCanInstall: () => false,
    });
    modal.update(status);
    modal.open();
    expect(document.querySelector("h2")?.textContent).toBe("Connected PC update");
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Update and restart",
    )!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(install).not.toHaveBeenCalled();
    modal.destroy();
  });
  it("only treats observed installation disconnect as a restart and verifies the target version", () => {
    const modal = createRemoteUpdateDialog({
      check: vi.fn(),
      install: vi.fn(),
      getCanInstall: () => true,
    });
    modal.update({ ...status, operation: "downloading" });
    modal.disconnected("offline");
    expect(document.body.textContent).toContain("Connection interrupted");
    expect(document.body.textContent).not.toContain("Update complete");
    modal.update({ ...status, operation: "installing" });
    modal.disconnected("offline");
    expect(document.body.textContent).toContain("Waiting for Laymux to restart");
    modal.update(status);
    expect(document.body.textContent).not.toContain("Update complete");
    modal.update({ ...status, currentVersion: "1.1.0", availableVersion: null });
    expect(document.body.textContent).toContain("Reconnected and verified the new version");
    modal.destroy();
  });
});
