import { afterEach, describe, expect, it, vi } from "vitest";
import { beginPaneDragLabel, currentPaneDragLabel } from "./pane-drag-label";

function dragEvent(setDragImage?: (el: Element, x: number, y: number) => void) {
  return { dataTransfer: { setDragImage } } as unknown as React.DragEvent;
}

describe("pane drag label (ADR-0392)", () => {
  afterEach(() => {
    window.dispatchEvent(new Event("dragend"));
    vi.useRealTimers();
  });

  it("shows the unit on a chip that leaves the page after the snapshot", () => {
    vi.useFakeTimers();
    const setDragImage = vi.fn();
    beginPaneDragLabel(dragEvent(setDragImage), { unit: "stack", text: "스택 · 탭 3개" });
    const chip = setDragImage.mock.calls[0][0] as HTMLElement;
    expect(chip.textContent).toBe("스택 · 탭 3개");
    expect(chip.dataset.unit).toBe("stack");
    expect(chip.isConnected).toBe(true);
    vi.runAllTimers();
    expect(chip.isConnected).toBe(false);
  });

  it("lets drop targets read the label until the drag ends", () => {
    beginPaneDragLabel(dragEvent(), { unit: "tab", text: "탭: claude" });
    expect(currentPaneDragLabel()).toEqual({ unit: "tab", text: "탭: claude" });
    window.dispatchEvent(new Event("dragend"));
    expect(currentPaneDragLabel()).toBeNull();
  });

  it("clears after a drop even when the source unmounts before dragend", () => {
    vi.useFakeTimers();
    beginPaneDragLabel(dragEvent(), { unit: "tab", text: "탭: pwsh" });
    window.dispatchEvent(new Event("drop"));
    // The drop target's own handler still sees the label.
    expect(currentPaneDragLabel()?.text).toBe("탭: pwsh");
    vi.runAllTimers();
    expect(currentPaneDragLabel()).toBeNull();
  });
});
