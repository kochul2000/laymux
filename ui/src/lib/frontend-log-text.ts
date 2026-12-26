// 콘솔에 넘긴 값을 진단 파일의 문구로 바꾼다 (ADR-0412).
//
// 값은 무엇이든 올 수 있다. 읽는 양에 상한을 두고, 읽다 던지는 값은 종류만 남긴다.
// 객체의 키 목록만은 엔진이 통째로 만든다. 키가 아주 많은 객체는 그만큼 든다.

// Rust의 `FRONTEND_LOG_*` 상한과 같다.
export const FRONTEND_LOG_MESSAGE_MAX_CHARS = 1_000;
export const FRONTEND_LOG_STACK_MAX_CHARS = 2_000;
/** 문구를 구분할 때 보는 인자의 수. */
const KEY_PARTS = 2;
/** 그 인자마다 보는 앞부분의 길이. */
export const FRONTEND_LOG_KEY_CHARS = 200;
/** 값 하나를 문구로 바꿀 때 들르는 값의 수와 깊이. */
const DESCRIBE_MAX_VALUES = 100;
const DESCRIBE_MAX_DEPTH = 4;
/** 객체 안에 든 문자열과 키 하나에서 남기는 길이. */
const DESCRIBE_STRING_CHARS = 200;
/** 이보다 긴 배열의 앞부분이 모두 바이트 값이면 바이트 묶음으로 본다. */
const BYTE_ARRAY_MIN_ITEMS = 16;
/** 이 비트 수에 담기지 않는 정수는 문자열로 바꾸는 데 오래 걸린다. */
const BIGINT_MAX_BITS = 64;
const UNPRINTABLE = "[unprintable]";
const SURROGATES = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

function kindOf(value: unknown): string {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return UNPRINTABLE;
  }
}

/** 다른 창에서 온 값과 취소된 Proxy에서도 던지지 않는다. */
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error || kindOf(value) === "[object Error]";
  } catch {
    return false;
  }
}

/** 길면 앞부분만 남기고 잘린 자리를 표시한다. */
function cut(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** 오류의 이름과 문구처럼 문자열이어야 하는 값. 아니면 종류만 남긴다. */
function label(value: unknown, maxChars: number): string {
  return typeof value === "string" ? cut(value, maxChars) : kindOf(value);
}

/** 터미널 입출력을 숫자 배열로 옮긴 것처럼 보이는지. 앞부분만 본다. */
function holdsBytes(items: readonly unknown[]): boolean {
  if (items.length <= BYTE_ARRAY_MIN_ITEMS) return false;
  for (let index = 0; index < BYTE_ARRAY_MIN_ITEMS; index += 1) {
    const item = items[index];
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 255) return false;
  }
  return true;
}

interface Walk {
  /** 더 들를 수 있는 값의 수. */
  left: number;
  /** 지금 읽고 있는 값과 그 조상들. 여기에 다시 나오는 값은 순환이다. */
  path: Set<object>;
}

function renderItems(items: readonly unknown[], depth: number, walk: Walk): string {
  if (holdsBytes(items)) return `[Array(${items.length})]`;
  const rendered: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (walk.left <= 0) {
      rendered.push("…");
      break;
    }
    rendered.push(render(items[index], depth + 1, walk));
  }
  return `[${rendered.join(",")}]`;
}

function renderFields(value: object, kind: string, depth: number, walk: Walk): string {
  const keys = Object.keys(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  // 자기 속성이 없는 Map·Set·Date 같은 값은 종류가 더 많이 알려 준다.
  if (keys.length === 0 && prototype !== Object.prototype && prototype !== null) return kind;
  const rendered: string[] = [];
  for (const key of keys) {
    if (walk.left <= 0) {
      rendered.push("…");
      break;
    }
    const field = (value as Record<string, unknown>)[key];
    const name = JSON.stringify(cut(key, DESCRIBE_STRING_CHARS));
    rendered.push(`${name}:${render(field, depth + 1, walk)}`);
  }
  return `{${rendered.join(",")}}`;
}

/** 예산 안에서 값을 JSON에 가까운 문구로 바꾼다. */
function render(value: unknown, depth: number, walk: Walk): string {
  walk.left -= 1;
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(cut(value, DESCRIBE_STRING_CHARS));
  if (typeof value === "function") return "[Function]";
  if (typeof value === "symbol") {
    return `Symbol(${cut(value.description ?? "", DESCRIBE_STRING_CHARS)})`;
  }
  if (typeof value === "bigint") {
    return BigInt.asIntN(BIGINT_MAX_BITS, value) === value ? String(value) : "[bigint]";
  }
  if (typeof value !== "object") return String(value);
  // 바이트 묶음은 크기만 남긴다. 터미널 입출력이 들어 있을 수 있다.
  if (ArrayBuffer.isView(value)) return `[${kindOf(value).slice(8, -1)}(${value.byteLength})]`;
  const kind = kindOf(value);
  if (kind === "[object ArrayBuffer]" || kind === "[object SharedArrayBuffer]") {
    return `[${kind.slice(8, -1)}(${(value as ArrayBuffer).byteLength})]`;
  }
  if (isError(value)) {
    // 문구의 맨 바깥에 놓인 오류는 그 문구의 대부분이어도 된다.
    const maxChars = depth === 0 ? FRONTEND_LOG_MESSAGE_MAX_CHARS : DESCRIBE_STRING_CHARS;
    return `${label(value.name, DESCRIBE_STRING_CHARS)}: ${label(value.message, maxChars)}`;
  }
  // DOM 노드에는 프레임워크가 붙인 큰 내부 값이 달려 있다.
  if (typeof Node !== "undefined" && value instanceof Node) return kind;
  if (depth >= DESCRIBE_MAX_DEPTH || walk.path.has(value)) return kind;
  walk.path.add(value);
  const rendered = Array.isArray(value)
    ? renderItems(value, depth, walk)
    : renderFields(value, kind, depth, walk);
  walk.path.delete(value);
  return rendered;
}

/** 콘솔에 넘긴 값 하나를 문구로 바꾼다. */
function describe(value: unknown): string {
  try {
    if (typeof value === "string") {
      const long = value.length > FRONTEND_LOG_MESSAGE_MAX_CHARS;
      return long ? value.slice(0, FRONTEND_LOG_MESSAGE_MAX_CHARS + 1) : value;
    }
    return render(value, 0, { left: DESCRIBE_MAX_VALUES, path: new Set() });
  } catch {
    return kindOf(value);
  }
}

/** 짝 없는 대리 문자가 남으면 Rust가 요청 전체를 거절한다. */
function wellFormed(text: string): string {
  return text.replace(SURROGATES, (match) => (match.length === 2 ? match : "\uFFFD"));
}

function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const kept = text.slice(0, maxChars - 1);
  // 대리 쌍의 앞쪽 절반만 남기지 않는다.
  return `${/[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept}…`;
}

/** 콘솔에 넘긴 값들을 상한에 맞춘 한 문구로 잇는다. */
export function messageOf(parts: readonly unknown[]): string {
  let message = "";
  for (const part of parts) {
    if (message.length > FRONTEND_LOG_MESSAGE_MAX_CHARS) break;
    message += (message ? " " : "") + describe(part);
  }
  // 먼저 자른다. 뒤의 치환이 큰 문자열 전체를 훑지 않는다.
  return wellFormed(clip(message, FRONTEND_LOG_MESSAGE_MAX_CHARS));
}

/** 스택이나 스택을 대신하는 위치를 상한에 맞춘다. */
export function clipStack(stack: string): string {
  return wellFormed(clip(stack, FRONTEND_LOG_STACK_MAX_CHARS));
}

/** 값들 가운데 스택을 가진 첫 오류의 스택. 읽다 던지는 값은 건너뛴다. */
export function stackOf(values: readonly unknown[]): string | undefined {
  for (const value of values) {
    try {
      if (!isError(value)) continue;
      const { stack } = value;
      if (typeof stack === "string" && stack) return clipStack(stack);
    } catch {
      // 다음 값을 본다.
    }
  }
  return undefined;
}

/** 두 갈래로 섞는 해시. 문구를 구분하되 문자열을 붙잡지 않는다. */
interface Hash {
  high: number;
  low: number;
}

const HASH_SEED: Readonly<Hash> = { high: 0x811c9dc5, low: 0x9747b28c };
const HASH_PRIME_HIGH = 0x01000193;
const HASH_PRIME_LOW = 0x5bd1e995;
/** 인자 사이, 오류의 이름과 문구 사이, 읽지 못한 값의 표시. 문구에 오지 않는 제어 문자다. */
const KEY_PART = 0x1f;
const KEY_FIELD = 0x1e;
const KEY_UNREADABLE = 0x1d;
/** 숫자가 든 16진 토막을 대신하는 글자. */
const KEY_NUMBER = 0x23;

function mix(hash: Hash, code: number): void {
  hash.high = Math.imul(hash.high ^ code, HASH_PRIME_HIGH);
  const low = Math.imul(hash.low ^ code, HASH_PRIME_LOW);
  hash.low = low ^ (low >>> 15);
}

/** 53비트 수. `Map`의 키로 쓴다. */
function finish(hash: Hash): number {
  return (hash.high >>> 0) * 0x200000 + (hash.low >>> 11);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isHexLetter(code: number): boolean {
  return (code >= 97 && code <= 102) || (code >= 65 && code <= 70);
}

/**
 * 문자열의 앞부분을 섞는다. 숫자가 든 16진 토막은 한 글자로 친다.
 *
 * `exceeded by 12ms`와 `exceeded by 13ms`, `pane-a1b2c3d4`와 `pane-9f8e7d6c`는 같은 문구다.
 */
function mixHead(hash: Hash, text: string): void {
  const end = Math.min(text.length, FRONTEND_LOG_KEY_CHARS);
  // 토막이 끝나야 숫자가 들었는지 안다. 토막의 처음으로 되돌릴 값을 들고 간다.
  let open = false;
  let numbered = false;
  let high = 0;
  let low = 0;
  for (let index = 0; index <= end; index += 1) {
    // 끝을 지난 한 자리는 열려 있는 토막을 닫는다.
    const code = index < end ? text.charCodeAt(index) : -1;
    const digit = isDigit(code);
    if (digit || isHexLetter(code)) {
      if (!open) {
        open = true;
        numbered = false;
        high = hash.high;
        low = hash.low;
      }
      numbered ||= digit;
    } else {
      if (open && numbered) {
        hash.high = high;
        hash.low = low;
        mix(hash, KEY_NUMBER);
      }
      open = false;
    }
    if (index < end) mix(hash, code);
  }
}

function mixValue(hash: Hash, value: unknown): void {
  if (typeof value === "string") {
    mixHead(hash, value);
  } else if (isError(value)) {
    const { name, message } = value;
    if (typeof name === "string") mixHead(hash, name);
    mix(hash, KEY_FIELD);
    if (typeof message === "string") mixHead(hash, message);
  } else {
    mixHead(hash, kindOf(value));
  }
}

/**
 * 한도를 함께 쓰는 문구의 이름. 앞의 두 인자의 종류와 앞부분만 본다.
 *
 * 둘째 인자까지 봐야 같은 머리말 아래의 서로 다른 오류를 따로 센다.
 */
export function keyOf(level: string, parts: readonly unknown[]): number {
  const hash = { ...HASH_SEED };
  mixHead(hash, level);
  const count = Math.min(parts.length, KEY_PARTS);
  for (let index = 0; index < count; index += 1) {
    mix(hash, KEY_PART);
    try {
      mixValue(hash, parts[index]);
    } catch {
      mix(hash, KEY_UNREADABLE);
    }
  }
  return finish(hash);
}

/** 이미 상한에 맞춘 문자열 하나를 구분하는 수. */
export function hashOf(text: string): number {
  const hash = { ...HASH_SEED };
  for (let index = 0; index < text.length; index += 1) mix(hash, text.charCodeAt(index));
  return finish(hash);
}
