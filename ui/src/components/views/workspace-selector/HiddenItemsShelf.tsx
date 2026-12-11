import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { DerivedHiddenItems, HiddenWorkspaceItem } from "@/lib/hidden-items";
import { EyeIcon, TrashIcon, XIcon } from "@/components/ui/icons";

interface HiddenItemsShelfProps {
  items: DerivedHiddenItems;
  onClose: () => void;
  onFocusAfterEmpty: () => void;
  onRestoreAll: () => void;
  onRestoreWorkspace: (item: HiddenWorkspaceItem, open: boolean) => void;
  /** Starts the host-owned close grace without showing or opening the workspace (ADR-0392). */
  onCloseWorkspace: (item: HiddenWorkspaceItem) => void;
}

/**
 * Workspace-only restore shelf. Hidden panes are intentionally NOT listed here —
 * each pane carries its own hide toggle in the pane control bar (ADR-0035).
 */
export function HiddenItemsShelf({
  items,
  onClose,
  onFocusAfterEmpty,
  onRestoreAll,
  onRestoreWorkspace,
  onCloseWorkspace,
}: HiddenItemsShelfProps) {
  const { t } = useTranslation("workspace");
  const headerRef = useRef<HTMLDivElement>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const rowKeys = items.hiddenWorkspaces.map((item) => `workspace:${item.workspace.id}`);

  useLayoutEffect(() => {
    const pendingIndex = pendingFocusIndexRef.current;
    if (pendingIndex === null) return;
    pendingFocusIndexRef.current = null;
    const rowButtons = document.querySelectorAll<HTMLButtonElement>(
      '#hidden-items-shelf [data-hidden-row-primary="true"]',
    );
    if (pendingIndex < rowButtons.length) rowButtons[pendingIndex]?.focus();
    else headerRef.current?.focus();
  }, [items.hiddenWorkspaces.length]);

  const prepareFocusAfterRemoval = (key: string) => {
    if (items.hiddenWorkspaces.length === 1) {
      onFocusAfterEmpty();
      return;
    }
    pendingFocusIndexRef.current = Math.max(0, rowKeys.indexOf(key));
  };

  return (
    <section
      id="hidden-items-shelf"
      data-testid="hidden-items-shelf"
      aria-label={t("hiddenItems.title")}
      className="hidden-items-shelf flex shrink-0 flex-col"
    >
      <div ref={headerRef} tabIndex={-1} className="flex shrink-0 items-center gap-1 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">
          {t("hiddenItems.titleCount", { count: items.hiddenWorkspaces.length })}
        </span>
        <button
          type="button"
          data-testid="hidden-items-restore-all"
          className="hidden-shelf-text-button hover-bg"
          onClick={() => {
            onFocusAfterEmpty();
            onRestoreAll();
          }}
        >
          {t("hiddenItems.restoreAll")}
        </button>
        <button
          type="button"
          data-testid="hidden-items-close"
          className="hidden-shelf-icon-button hover-bg"
          aria-label={t("hiddenItems.close")}
          title={t("hiddenItems.close")}
          onClick={onClose}
        >
          <XIcon size={12} />
        </button>
      </div>

      <div className="empty-view-scroll min-h-0 overflow-y-auto px-1 pb-1">
        {items.hiddenWorkspaces.map((item) => {
          const key = `workspace:${item.workspace.id}`;
          return (
            <div
              key={key}
              data-testid={`hidden-workspace-${item.workspace.id}`}
              className="hidden-shelf-row"
            >
              <button
                type="button"
                data-hidden-row-primary="true"
                data-testid={`hidden-workspace-primary-${item.workspace.id}`}
                className="hidden-shelf-primary hover-bg"
                aria-label={t("hiddenItems.showAndOpenLabel", {
                  name: item.workspace.name,
                })}
                title={t("hiddenItems.showAndOpen")}
                onClick={() => {
                  prepareFocusAfterRemoval(key);
                  onRestoreWorkspace(item, true);
                }}
              >
                <span className="truncate">{item.workspace.name}</span>
              </button>
              <button
                type="button"
                data-testid={`hidden-workspace-show-only-${item.workspace.id}`}
                className="hidden-shelf-icon-button hover-bg"
                aria-label={t("hiddenItems.showOnlyWorkspaceLabel", {
                  name: item.workspace.name,
                })}
                title={t("hiddenItems.showOnly")}
                onClick={() => {
                  prepareFocusAfterRemoval(key);
                  onRestoreWorkspace(item, false);
                }}
              >
                <EyeIcon size={12} />
              </button>
              <button
                type="button"
                data-testid={`hidden-workspace-close-${item.workspace.id}`}
                className="hidden-shelf-icon-button hidden-shelf-danger-button hover-bg"
                aria-label={t("hiddenItems.closeWorkspaceLabel", {
                  name: item.workspace.name,
                })}
                title={t("hiddenItems.closeWorkspace")}
                onClick={() => {
                  prepareFocusAfterRemoval(key);
                  onCloseWorkspace(item);
                }}
              >
                <TrashIcon size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
