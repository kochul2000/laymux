import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { QuickButton, QuickTerminal } from "./QuickTerminal";

vi.mock("@/components/views/TerminalView", () => ({
  TerminalView: () => <input className="terminal-surface" data-testid="shell" />,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("백드롭은 창 안의 조작을 허용하고 바깥 클릭과 포커스 이탈 시 같은 셸을 최소화한다", () => {
  const { container } = render(
    <>
      <QuickButton />
      <QuickTerminal />
      <input data-testid="outside" />
    </>,
  );
  const toggle = screen.getByLabelText("terminal.quickTitle");
  fireEvent.click(toggle);
  const shell = screen.getByTestId("shell");
  const outside = screen.getByTestId("outside");
  fireEvent.pointerDown(outside);
  expect(shell).toBeVisible();
  const backdrop = screen.getByTitle("terminal.quickBackdrop");
  fireEvent.click(backdrop);
  expect(container.querySelector(".quick-backdrop")).toBeVisible();
  fireEvent.focusIn(screen.getByTitle("terminal.quickMax"));
  expect(shell).toBeVisible();
  fireEvent.pointerDown(outside);
  expect(shell).not.toBeVisible();
  expect(container.querySelector(".quick-backdrop")).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByTestId("shell")).toBe(shell);
  fireEvent.focusIn(outside);
  expect(shell).not.toBeVisible();
  fireEvent.click(toggle);
  fireEvent.click(backdrop);
  fireEvent.click(screen.getByTitle("terminal.quickClose"));
  expect(useQuickTerminalStore.getState().session).toBeNull();
  expect(screen.queryByTestId("shell")).toBeNull();
});
