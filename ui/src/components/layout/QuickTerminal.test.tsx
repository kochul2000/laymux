import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { QuickButton, QuickTerminal } from "./QuickTerminal";

vi.mock("@/components/views/TerminalView", () => ({
  TerminalView: () => <input className="terminal-surface" data-testid="shell" />,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

beforeEach(() => {
  useQuickTerminalStore.setState(useQuickTerminalStore.getInitialState());
});

it("최소화와 종료 시 직전 입력란에 포커스를 돌리고 바깥 클릭은 가로채지 않는다", async () => {
  render(
    <>
      <input data-testid="prior" />
      <QuickButton />
      <QuickTerminal />
      <input data-testid="other" />
    </>,
  );
  const prior = screen.getByTestId("prior");
  const open = screen.getByLabelText("terminal.quickTitle");
  prior.focus();
  for (const action of ["terminal.quickHide", "terminal.quickClose"]) {
    fireEvent.click(open);
    act(() => screen.getByTestId("shell").focus());
    fireEvent.click(screen.getByTitle(action));
    await Promise.resolve();
    expect(prior).toHaveFocus();
  }
  fireEvent.click(open);
  act(() => screen.getByTestId("shell").focus());
  const other = screen.getByTestId("other");
  fireEvent.pointerDown(other);
  other.focus();
  await Promise.resolve();
  expect(other).toHaveFocus();
});

it("배경을 가리지 않고 기본으로 자동 최소화하며 핀을 고정하면 포커스가 나가도 유지한다", () => {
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
  const pin = screen.getByTitle("terminal.quickPin");
  expect(pin).toHaveAttribute("aria-pressed", "false");
  expect(container.querySelector(".quick-backdrop")).toBeNull();
  fireEvent.focusIn(screen.getByTitle("terminal.quickMax"));
  expect(shell).toBeVisible();
  fireEvent.pointerDown(outside);
  expect(shell).not.toBeVisible();
  fireEvent.click(toggle);
  expect(screen.getByTestId("shell")).toBe(shell);
  fireEvent.focusIn(outside);
  expect(shell).not.toBeVisible();
  fireEvent.click(toggle);
  fireEvent.click(pin);
  expect(pin).toHaveAttribute("aria-pressed", "true");
  expect(pin).toHaveAttribute("title", "terminal.quickUnpin");
  expect(container.querySelector(".quick-backdrop")).toBeNull();
  fireEvent.pointerDown(outside);
  fireEvent.focusIn(outside);
  fireEvent.blur(window);
  expect(shell).toBeVisible();
  fireEvent.click(screen.getByTitle("terminal.quickHide"));
  expect(shell).not.toBeVisible();
  fireEvent.click(toggle);
  expect(screen.getByTestId("shell")).toBe(shell);
  fireEvent.click(pin);
  fireEvent.blur(window);
  expect(shell).not.toBeVisible();
  fireEvent.click(toggle);
  fireEvent.click(screen.getByTitle("terminal.quickClose"));
  expect(useQuickTerminalStore.getState().session).toBeNull();
  expect(screen.queryByTestId("shell")).toBeNull();
});
