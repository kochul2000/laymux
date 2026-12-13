import { useEffect, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Terminal, Minus, Square, Copy, X, ChevronDown } from "lucide-react";
import { useQuickTerminalStore } from "@/stores/quick-terminal-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useResolvedKeybinding } from "@/lib/keybinding-registry";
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
        className="quick-action relative shrink-0"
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
        <Terminal size={16} />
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
  const { session } = useQuickTerminalStore();
  return session ? <FloatingShell key={session.id} session={session} /> : null;
}

function FloatingShell({ session }: { session: { id: string; profile: string; cwd?: string } }) {
  const { visible, hide, close, select, pending, cancel, replace } = useQuickTerminalStore();
  const { t } = useTranslation("settings");
  const profiles = useSettingsStore((s) => s.profiles);
  const { drag, max, toggleMax, style } = useBounds();
  const focused = useQuickTerminalStore((s) => s.focused);
  useEffect(() => {
    if (!visible) return;
    const onFocus = (e: FocusEvent) =>
      useQuickTerminalStore.setState({
        focused: !!(
          e.target instanceof Element && e.target.closest(".quick-panel .terminal-surface")
        ),
      });
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [visible]);
  const maxLabel = t(max ? "terminal.quickRestore" : "terminal.quickMax");
  return (
    <section
      onKeyDown={(e) => {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^[1-9]$/.test(e.key))
          e.stopPropagation();
      }}
      data-screenshot-occluder="true"
      className="quick-panel"
      aria-label={t("terminal.quickTitle")}
      style={{ ...style, display: visible ? "flex" : "none" }}
    >
      <header className="quick-header">
        <Terminal size={15} />
        <label className="quick-profile">
          <span>{session.profile}</span>
          <ChevronDown size={12} />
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
        <button className="quick-action" title={t("terminal.quickHide")} onClick={hide}>
          <Minus size={14} />
        </button>
        <button className="quick-action" title={maxLabel} onClick={toggleMax}>
          {max ? <Copy size={13} /> : <Square size={12} />}
        </button>
        <button
          className="quick-action"
          title={t("terminal.quickClose")}
          onClick={() => close(session.id)}
        >
          <X size={15} />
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
          onQuickExit={() => close(session.id)}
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
