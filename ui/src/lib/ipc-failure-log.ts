// 실패한 Tauri IPC 요청이 어느 명령의 무엇이었는지를 진단 파일에 남긴다 (ADR-0415).
//
// Tauri는 커스텀 프로토콜 요청이 한 번 실패하면 페이지가 사는 동안 postMessage로 바꾸고,
// 콘솔에는 오류만 찍는다. 요청은 전역 `fetch`를 지나므로 여기서 지켜본다.
// 성공한 응답의 값은 그대로 돌려준다. 본문의 내용은 남기지 않는다. 엔진의 JSON 오류 문구는
// 본문의 앞부분을 담고 Tauri가 그것을 콘솔에 찍으므로, 해석 실패는 고정된 문구로 바꾼다.

/** `convertFileSrc(command, "ipc")`가 만드는 주소. 앞은 Windows, 뒤는 그 밖의 플랫폼이다. */
const IPC_URL = /^(?:https?:\/\/ipc\.localhost|ipc:\/\/localhost)\/([^?#]*)/;
const UNREADABLE = "IPC response body is not valid JSON";
const MESSAGE = "[ipc] custom protocol request failed";

/** 남긴 실패가 요청을 보내다 났는지, 본문을 읽다 났는지. */
type Stage = "request" | "body";

type Report = (message: string, detail: Record<string, unknown>) => void;

function commandOf(input: RequestInfo | URL): string | undefined {
  const url = input instanceof Request ? input.url : String(input);
  const path = IPC_URL.exec(url)?.[1];
  if (path === undefined) return undefined;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** 오류의 종류. 문구는 응답 본문의 일부를 담을 수 있어 남기지 않는다. */
function nameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** 전역 `fetch`를 지나는 IPC 요청의 실패를 남긴다. 돌려준 함수가 설치를 되돌린다. */
export function installIpcFailureLog(
  target: { fetch: typeof fetch } = window,
  report: Report = (message, detail) => console.warn(message, detail),
  ticks: () => number = () => performance.now(),
): () => void {
  const original = target.fetch;

  function watch(command: string, startedAt: number, response: Response): Response {
    const failed = (error: unknown, bytes?: number) => {
      fail(command, "body", startedAt, error, {
        status: response.status,
        contentType: response.headers.get("content-type"),
        tauriResponse: response.headers.get("tauri-response"),
        ...(bytes === undefined ? {} : { bytes }),
      });
    };
    const reading = async <T>(read: Promise<T>): Promise<T> => {
      try {
        return await read;
      } catch (error) {
        failed(error);
        throw error;
      }
    };
    const text = response.text.bind(response);
    const arrayBuffer = response.arrayBuffer.bind(response);
    response.text = () => reading(text());
    response.arrayBuffer = () => reading(arrayBuffer());
    // 해석하지 못한 본문의 길이를 알려면 바이트로 먼저 읽어야 한다.
    response.json = async () => {
      const body = await reading(arrayBuffer());
      try {
        return JSON.parse(new TextDecoder().decode(body)) as unknown;
      } catch {
        const error = new SyntaxError(UNREADABLE);
        failed(error, body.byteLength);
        throw error;
      }
    };
    return response;
  }

  function fail(
    command: string,
    stage: Stage,
    startedAt: number,
    error: unknown,
    detail: Record<string, unknown> = {},
  ) {
    try {
      const elapsedMs = Math.round(ticks() - startedAt);
      report(MESSAGE, { command, stage, error: nameOf(error), ...detail, elapsedMs });
    } catch {
      // 기록의 실패가 호출자가 받을 오류를 바꾸지 않는다.
    }
  }

  const wrapped: typeof fetch = (input, init) => {
    const request = original.call(target, input, init);
    const command = commandOf(input);
    if (command === undefined) return request;
    const startedAt = ticks();
    return request.then(
      (response) => watch(command, startedAt, response),
      (error: unknown) => {
        fail(command, "request", startedAt, error);
        throw error;
      },
    );
  };
  target.fetch = wrapped;
  return () => {
    // 그 위에 다른 래퍼가 올라가 있으면 두고 간다. 되돌리면 그 래퍼까지 사라진다.
    if (target.fetch === wrapped) target.fetch = original;
  };
}
