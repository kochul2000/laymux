import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DiagnosticsGroup } from "./DiagnosticsGroup";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const BUNDLE = "C:\\state\\diagnostics\\laymux-diagnostics-20261225-000000.zip";

describe("DiagnosticsGroup", () => {
  // 블록으로 감싼다. 돌려준 함수는 정리 함수로 불린다.
  beforeEach(() => {
    invoke.mockReset();
  });

  it("내보내기를 요청하고 만든 파일의 위치를 보여 준다", async () => {
    let finish: (value: unknown) => void = () => {};
    invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<DiagnosticsGroup />);
    expect(screen.queryByTestId("diagnostics-export-path")).toBeNull();
    // 결과를 알릴 자리는 결과보다 먼저 있어야 한다. 함께 생긴 자리는 알리지 않는다.
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();

    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));

    // 경로를 고르지 않는다. 대상과 위치는 Rust가 정한다.
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("export_diagnostics"));
    const button = screen.getByTestId("diagnostics-export-btn");
    expect(button).toBeDisabled();
    // 비활성 버튼은 이유를 포인터 자리에서 말한다.
    expect(button).toHaveAttribute("title", button.textContent);
    expect(button.textContent).not.toBe("");

    finish({ path: BUNDLE, files: 4 });

    await waitFor(() =>
      expect(screen.getByTestId("diagnostics-export-path")).toHaveTextContent(BUNDLE),
    );
    expect(screen.getByTestId("diagnostics-export-btn")).toBeEnabled();
    expect(screen.getByTestId("diagnostics-export-btn")).not.toHaveAttribute("title");
    expect(screen.queryByTestId("diagnostics-error")).toBeNull();
    // 결과는 화면 읽기 프로그램에도 알린다.
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(BUNDLE);
  });

  it("만든 파일을 파일 관리자에서 보여 준다", async () => {
    invoke.mockResolvedValue({ path: BUNDLE, files: 4 });
    render(<DiagnosticsGroup />);
    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));

    fireEvent.click(await screen.findByTestId("diagnostics-reveal-btn"));

    expect(invoke).toHaveBeenLastCalledWith("open_in_os", {
      path: BUNDLE,
      wslDistro: null,
      mode: "reveal",
    });
    expect(screen.queryByTestId("diagnostics-reveal-error")).toBeNull();
  });

  it("파일 관리자를 열지 못하면 그 사유를 내보내기 실패와 구분해 보여 준다", async () => {
    invoke.mockResolvedValueOnce({ path: BUNDLE, files: 4 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<DiagnosticsGroup />);
    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));
    const reveal = await screen.findByTestId("diagnostics-reveal-btn");

    invoke.mockRejectedValueOnce("explorer is missing");
    fireEvent.click(reveal);

    const failure = await screen.findByTestId("diagnostics-reveal-error");
    expect(failure).toHaveTextContent("explorer is missing");
    expect(failure).toHaveAttribute("role", "alert");
    expect(screen.queryByTestId("diagnostics-error")).toBeNull();
    expect(screen.getByTestId("diagnostics-export-path")).toHaveTextContent(BUNDLE);
  });

  it("다시 내보내기가 실패하면 이전 파일을 방금 결과처럼 남기지 않는다", async () => {
    invoke.mockResolvedValueOnce({ path: BUNDLE, files: 4 });
    render(<DiagnosticsGroup />);
    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));
    await screen.findByTestId("diagnostics-export-path");

    invoke.mockRejectedValueOnce("IO: disk is full");
    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));

    const failure = await screen.findByTestId("diagnostics-error");
    expect(failure).toHaveTextContent("IO: disk is full");
    expect(failure).toHaveAttribute("role", "alert");
    expect(screen.queryByTestId("diagnostics-export-path")).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("실패 사유를 보여 주고 다시 시도하면 지운다", async () => {
    invoke.mockRejectedValueOnce("IO: disk is full");
    render(<DiagnosticsGroup />);

    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));

    expect(await screen.findByTestId("diagnostics-error")).toHaveTextContent("IO: disk is full");
    expect(screen.queryByTestId("diagnostics-export-path")).toBeNull();
    expect(screen.getByTestId("diagnostics-export-btn")).toBeEnabled();

    invoke.mockResolvedValue({ path: BUNDLE, files: 4 });
    fireEvent.click(screen.getByTestId("diagnostics-export-btn"));

    await screen.findByTestId("diagnostics-export-path");
    expect(screen.queryByTestId("diagnostics-error")).toBeNull();
  });
});
