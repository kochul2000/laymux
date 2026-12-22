import { useEffect, useLayoutEffect, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  MinusIcon,
  PictureInPictureIcon,
  PinIcon,
  SquareIcon,
  TerminalPromptIcon,
  XIcon,
} from "@/components/ui/icons";
import { type QuickSession, useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { useSettingsStore } from "@/stores/settings-store";
import { matchesKeybinding, useResolvedKeybinding } from "@/lib/keybinding-registry";
import { clipboardWriteText } from "@/lib/tauri-api";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { TerminalView } from "@/components/views/TerminalView";
import "./quick-terminal.css";

export function QuickButton() {
  const { t } = useTranslation("settings");
  const { visible, session, toggle, select } = useQuickTerminalStore();
  const profiles = useSettingsStore((s) => s.profiles);
  const binding = useResolvedKeybinding("quickTerminal.toggle");
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const title = t("terminal.quickTitle");
  return (
    <>
      <button
        className="quick-action quick-dock relative shrink-0"
        aria-label={title}
        aria-pressed={visible}
        title={binding ? title + " (" + binding + ")" : title}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setAnchor(null);
          toggle();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setAnchor(e.currentTarget);
        }}
      >
        <PictureInPictureIcon size={15} />
        {session && !visible && <span className="quick-dot" />}
      </button>
      {anchor && (
        <ActionMenu label={title} anchor={anchor} onClose={() => setAnchor(null)}>
          {profiles.map((p) => (
            <button
              className="quick-menu-item"
              role="menuitem"
              key={p.name}
              onClick={() => {
                setAnchor(null);
                select(p.name);
              }}
            >
              {p.name}
            </button>
          ))}
        </ActionMenu>
      )}
    </>
  );
}

type Bounds = { left: number; top: number; width: number; height: number };
const positionKey = "laymux.quickTerminal.bounds";
function fit(box: Bounds) {
  const width = Math.min(innerWidth, Math.max(320, box.width));
  const height = Math.min(innerHeight, Math.max(160, box.height));
  return {
    width,
    height,
    left: Math.max(0, Math.min(innerWidth - width, box.left)),
    top: Math.max(0, Math.min(innerHeight - height, box.top)),
  };
}
function initialBox() {
  try {
    const box = JSON.parse(localStorage.getItem(positionKey) ?? "null");
    if (box && [box.width, box.height, box.top, box.left].every(Number.isFinite)) return fit(box);
  } catch {
    /* 위치 저장소가 없어도 기본 위치에서 연다. */
  }
  return fit({
    width: innerWidth * 0.65,
    height: innerHeight * 0.4,
    left: innerWidth * 0.175,
    top: innerHeight * 0.6 - 36,
  });
}

function useBounds() {
  const [box, setBox] = useState(initialBox);
  const [max, setMax] = useState(false);
  useEffect(() => {
    const resize = () => setBox((b) => fit(b));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  function drag(e: PointerEvent<HTMLElement>, side = "") {
    if (max || e.button !== 0) return;
    e.preventDefault();
    const node = e.currentTarget;
    node.setPointerCapture(e.pointerId);
    let last = box;
    const move = (p: globalThis.PointerEvent) => {
      const dx = p.clientX - e.clientX,
        dy = p.clientY - e.clientY;
      const left = side.includes("w")
        ? Math.max(0, Math.min(box.left + box.width - 320, box.left + dx))
        : box.left;
      const top = side.includes("n")
        ? Math.max(0, Math.min(box.top + box.height - 160, box.top + dy))
        : box.top;
      const right = box.left + box.width + (side.includes("e") ? dx : 0);
      const bottom = box.top + box.height + (side.includes("s") ? dy : 0);
      last = fit(
        side
          ? {
              left,
              top,
              width: Math.min(innerWidth, right) - left,
              height: Math.min(innerHeight, bottom) - top,
            }
          : { ...box, left: left + dx, top: top + dy },
      );
      setBox(last);
    };
    node.addEventListener("pointermove", move);
    node.addEventListener(
      "lostpointercapture",
      () => {
        node.removeEventListener("pointermove", move);
        try {
          localStorage.setItem(positionKey, JSON.stringify(last));
        } catch {
          /* 현재 창에만 적용 */
        }
      },
      { once: true },
    );
  }
  return { drag, max, toggleMax: () => setMax((v) => !v), style: max ? { inset: 0 } : box };
}

export function QuickTerminal() {
  const session = useQuickTerminalStore((s) => s.session);
  return session ? <FloatingShell key={session.id} session={session} /> : null;
}

function FloatingShell({ session }: { session: QuickSession }) {
  const {
    visible,
    hide,
    close,
    select,
    pending,
    cancel,
    replace,
    pinned,
    togglePin,
    leave,
    focused,
  } = useQuickTerminalStore();
  const { t } = useTranslation("settings");
  const profiles = useSettingsStore((s) => s.profiles);
  const { drag, max, toggleMax, style } = useBounds();
  const copyKeys = useResolvedKeybinding("pane.copyIdentifier");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copyState === "idle") return;
    const reset = setTimeout(() => setCopyState("idle"), 1200);
    return () => clearTimeout(reset);
  }, [copyState]);
  const copyId = async () => {
    try {
      await clipboardWriteText(session.id);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };
  const copyLabel = t(
    copyState === "copied"
      ? "terminal.quickCopiedId"
      : copyState === "failed"
        ? "terminal.quickCopyFailed"
        : "terminal.quickCopyId",
  );
  useLayoutEffect(() => {
    if (!visible) return;
    let previous = document.activeElement;
    const leavePanel = () => {
      previous = null;
      leave();
    };
    const onInteraction = (e: Event) => {
      if (!(e.target instanceof Element)) return;
      if (!e.target.closest(".quick-panel, .quick-dock, .ui-action-menu:has(.quick-menu-item)"))
        leavePanel();
      if (e.type === "focusin") {
        if (
          e instanceof FocusEvent &&
          e.target.closest(".quick-panel") &&
          e.relatedTarget instanceof HTMLElement &&
          !e.relatedTarget.closest(".quick-panel")
        ) {
          previous = e.relatedTarget;
        }
        useQuickTerminalStore.setState({
          focused: Boolean(e.target.closest(".quick-panel .terminal-surface")),
        });
      }
    };
    document.addEventListener("pointerdown", onInteraction, true);
    document.addEventListener("focusin", onInteraction, true);
    window.addEventListener("blur", leavePanel);
    return () => {
      document.removeEventListener("pointerdown", onInteraction, true);
      document.removeEventListener("focusin", onInteraction, true);
      window.removeEventListener("blur", leavePanel);
      const target = previous;
      if (!(target instanceof HTMLElement) || useQuickTerminalStore.getState().visible) return;
      // React가 커밋 전 포커스를 복구한 뒤, 새로 선택한 입력란이 없을 때만 돌아간다.
      queueMicrotask(() => {
        const current = document.activeElement;
        if (
          target.isConnected &&
          !useQuickTerminalStore.getState().visible &&
          (current === document.body || current?.closest(".quick-panel"))
        ) {
          target.focus({ preventScroll: true });
        }
      });
    };
  }, [visible, leave]);
  const maxLabel = t(max ? "terminal.quickRestore" : "terminal.quickMax");
  return (
    <section
      onKeyDown={(e) => {
        if (
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          matchesKeybinding(e, "pane.copyIdentifier")
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void copyId();
          return;
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^[1-9]$/.test(e.key))
          e.stopPropagation();
      }}
      data-screenshot-occluder="true"
      className="quick-panel"
      aria-label={t("terminal.quickTitle")}
      style={{ ...style, display: visible ? "flex" : "none" }}
    >
      <header className="quick-header">
        <button
          type="button"
          className="quick-id"
          data-copy-state={copyState}
          aria-label={copyLabel}
          title={`${copyLabel}${copyKeys ? " (" + copyKeys + ")" : ""}\n${session.id}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void copyId()}
        >
          {copyState === "copied" ? <CheckIcon size={13} /> : <TerminalPromptIcon size={13} />}
          {session.id.slice(6, 14)}
        </button>
        <label className="quick-profile">
          <span>{session.profile}</span>
          <ChevronDownIcon size={12} />
          <select
            aria-label={t("terminal.quickProfile")}
            value={session.profile}
            onChange={(e) => select(e.target.value)}
          >
            {!profiles.some((p) => p.name === session.profile) && (
              <option>{session.profile}</option>
            )}
            {profiles.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </select>
        </label>
        <div className="quick-grip" onPointerDown={(e) => drag(e)} onDoubleClick={toggleMax}>
          {t("terminal.quickTitle")}
        </div>
        <button
          className="quick-action"
          title={t(pinned ? "terminal.quickUnpin" : "terminal.quickPin")}
          aria-label={t("terminal.quickPinLabel")}
          aria-pressed={pinned}
          onMouseDown={(e) => e.preventDefault()}
          onClick={togglePin}
        >
          <PinIcon size={14} />
        </button>
        <button className="quick-action" title={t("terminal.quickHide")} onClick={hide}>
          <MinusIcon size={14} />
        </button>
        <button className="quick-action" title={maxLabel} onClick={toggleMax}>
          {max ? <CopyIcon size={13} /> : <SquareIcon size={12} />}
        </button>
        <button
          className="quick-action"
          title={t("terminal.quickClose")}
          onClick={() => close(session.id)}
        >
          <XIcon size={14} />
        </button>
      </header>
      {pending && (
        <div className="quick-confirm">
          <span>{pending}</span>
          <button onClick={replace}>{t("terminal.quickSwitch")}</button>
          <button onClick={cancel}>{t("terminal.quickCancel")}</button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <TerminalView
          instanceId={session.id}
          profile={session.profile}
          syncGroup=""
          cwdSend={false}
          cwdReceive={false}
          isFocused={visible && focused && !pending}
          isUserRestart
          restartCwd={session.cwd}
          resumeQuick={session.resumeQuick}
          onQuickExit={(reason) => close(session.id, reason)}
        />
      </div>
      {!max &&
        ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((side) => (
          <div
            key={side}
            className="quick-edge"
            data-edge={side}
            style={{ cursor: side + "-resize" }}
            onPointerDown={(e) => drag(e, side)}
          />
        ))}
    </section>
  );
}
