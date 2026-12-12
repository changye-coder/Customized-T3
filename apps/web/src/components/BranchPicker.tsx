import { useLegendListRef } from "~/hooks/useLegendListRef";
import { trimAsciiWhitespace, type VcsRef } from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { T, useGT } from "gt-react";

import { MiddleTruncate } from "./ui/middle-truncate";
import { cn } from "../lib/utils";
import { RefreshIcon } from "./ui/refresh-icon";
import { Switch } from "./ui/switch";
import { getVirtualizedScrollFadeClassName } from "./ui/scroll-area";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
  ComboboxPopup,
  ComboboxStatus,
} from "./ui/combobox";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { getBranchPickerItems } from "./BranchToolbar.logic";
import { Button } from "./ui/button";

export function BranchPicker({
  branches,
  createBranchItemValue = null,
  checkoutPullRequestItemValue = null,
  subagentWorktreeCount,
  selectedSubagentWorktree,
  value,
  query,
  onQueryChange,
  open,
  onOpenChange,
  onSelectItem,
  hasNextPage,
  isFetchingNextPage,
  onLoadNext,
  statusText,
  isLoadingRefs = false,
  notice,
  originControl,
  popupProps,
  renderItem,
  getItemType,
  children,
}: {
  branches: ReadonlyMap<string, VcsRef>;
  createBranchItemValue?: string | null;
  checkoutPullRequestItemValue?: string | null;
  subagentWorktreeCount: number;
  selectedSubagentWorktree: boolean;
  value: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectItem: (value: string) => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadNext: () => void;
  statusText: string | null;
  isLoadingRefs?: boolean;
  notice?: string | null | undefined;
  originControl?: { checked: boolean; onCheckedChange: (checked: boolean) => void } | undefined;
  popupProps: Omit<ComponentProps<typeof ComboboxPopup>, "children">;
  renderItem: (value: string, index: number) => ReactNode;
  getItemType?: ((value: string) => string) | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  const normalizedQuery = trimAsciiWhitespace(query).toLowerCase();
  const autoExpanded = normalizedQuery.length > 0 || selectedSubagentWorktree;
  const [expansion, setExpansion] = useState<{ autoExpanded: boolean; expanded: boolean } | null>(
    null,
  );
  if (expansion !== null && (!open || expansion.autoExpanded !== autoExpanded)) {
    setExpansion(null);
  }
  const expanded = expansion?.autoExpanded === autoExpanded ? expansion.expanded : autoExpanded;
  const { items, filteredItems, rows, rowIndexByOption } = getBranchPickerItems({
    branches: branches.values(),
    normalizedQuery,
    createBranchItemValue,
    checkoutPullRequestItemValue,
    showSubagentWorktrees: expanded,
  });
  const highlightedValueRef = useRef<string | null>(null);
  const startFromOriginSwitchId = useId();
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) highlightedValueRef.current = null;
    onOpenChange(nextOpen);
  };
  const [showTopBranchScrollFade, setShowTopBranchScrollFade] = useState(false);
  const [showBottomBranchScrollFade, setShowBottomBranchScrollFade] = useState(false);
  const fetchNextBranchPage = () => {
    if (!hasNextPage || isFetchingNextPage) {
      return;
    }

    onLoadNext();
  };
  const branchListRef = useRef<LegendListRef | null>(null);
  const updateBranchListScrollFades = () => {
    const metrics = branchListRef.current?.getState();
    if (!metrics) return;
    setShowTopBranchScrollFade(!metrics.isAtStart);
    setShowBottomBranchScrollFade(!metrics.isAtEnd);
  };
  const branchScrollRef = useLegendListRef(branchListRef, updateBranchListScrollFades);

  return (
    <Combobox
      items={items}
      filteredItems={filteredItems}
      autoHighlight
      virtualized
      onItemHighlighted={(value, eventDetails) => {
        highlightedValueRef.current = typeof value === "string" ? value : null;
        const rowIndex = rowIndexByOption[eventDetails.index];
        if (!open || rowIndex === undefined || eventDetails.reason !== "keyboard") {
          return;
        }
        void branchListRef.current?.scrollIndexIntoView?.({
          index: rowIndex,
          animated: false,
        });
      }}
      onOpenChange={handleOpenChange}
      open={open}
      value={value}
    >
      {children}
      <ComboboxPopup {...popupProps}>
        <ComboboxSearchInput
          placeholder={gt`Search refs...`}
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
            void branchListRef.current?.scrollToOffset?.({ offset: 0, animated: false });
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
              return;
            const highlightedValue = highlightedValueRef.current;
            if (highlightedValue === null || !filteredItems.includes(highlightedValue)) return;
            (
              event as typeof event & { preventBaseUIHandler?: () => void }
            ).preventBaseUIHandler?.();
            event.preventDefault();
            event.stopPropagation();
            highlightedValueRef.current = null;
            onSelectItem(highlightedValue);
          }}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {!isLoadingRefs && (normalizedQuery.length > 0 || subagentWorktreeCount === 0) ? (
            <ComboboxEmpty>
              <T>No refs found.</T>
            </ComboboxEmpty>
          ) : null}
          <div className="relative flex min-h-0 w-full max-h-56 flex-1 flex-col overflow-hidden">
            <ComboboxListVirtualized className="flex size-full min-h-0 min-w-0 flex-col">
              <LegendList
                ref={branchScrollRef}
                data={rows}
                initialScrollOffset={0}
                keyExtractor={(row) =>
                  row.type === "heading" ? `heading:${row.group}` : row.value
                }
                getItemType={(row) =>
                  row.type === "heading" ? "heading" : (getItemType?.(row.value) ?? "branch")
                }
                renderItem={({ item }) =>
                  item.type === "heading" ? (
                    <div
                      role="presentation"
                      className="px-2.5 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground"
                    >
                      {item.group === "local" ? <T>Local branches</T> : <T>Remote branches</T>}
                    </div>
                  ) : (
                    renderItem(item.value, item.index)
                  )
                }
                extraData={renderItem}
                estimatedItemSize={28}
                drawDistance={336}
                onScroll={updateBranchListScrollFades}
                onLayout={updateBranchListScrollFades}
                onReady={updateBranchListScrollFades}
                onEndReached={fetchNextBranchPage}
                onEndReachedThreshold={0.5}
                className={cn(
                  "min-h-0 max-h-56 scrollbar-gutter-stable overflow-x-hidden overscroll-y-contain ps-1 pe-0 py-2",
                  getVirtualizedScrollFadeClassName({
                    top: showTopBranchScrollFade,
                    bottom: showBottomBranchScrollFade,
                  }),
                )}
              />
            </ComboboxListVirtualized>
          </div>
          {subagentWorktreeCount > 0 || hasNextPage ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2 pb-1">
              {subagentWorktreeCount > 0 ? (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={expanded}
                  onClick={() => setExpansion({ autoExpanded, expanded: !expanded })}
                >
                  {expanded ? <ChevronDownIcon aria-hidden /> : <ChevronRightIcon aria-hidden />}
                  {gt`Subagent worktrees (${{ count: subagentWorktreeCount }})`}
                </Button>
              ) : null}
              {hasNextPage ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={isFetchingNextPage}
                  onClick={fetchNextBranchPage}
                >
                  {gt`Load more`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {originControl ? (
            <SharedTooltipTrigger
              render={
                <label
                  htmlFor={startFromOriginSwitchId}
                  className="flex cursor-pointer items-center justify-between gap-3 border-t border-border/60 px-3 py-2 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-muted-foreground">
                    <RefreshIcon aria-hidden="true" className="size-3 shrink-0" />
                    <span className="truncate">
                      <T>Start from remote</T>
                    </span>
                  </span>
                  <Switch
                    id={startFromOriginSwitchId}
                    checked={originControl.checked}
                    size="sm"
                    aria-label={gt`Start worktree from remote`}
                    onCheckedChange={(checked) => originControl.onCheckedChange(Boolean(checked))}
                  />
                </label>
              }
              label={
                <>
                  <T>
                    Uses the latest commit of the base branch’s tracked remote branch, even if its
                    name differs. Otherwise uses the same-named branch on origin. Uses your local
                    branch if that remote branch is missing.
                  </T>
                </>
              }
              className="max-w-72 whitespace-normal"
            />
          ) : null}
          {notice ? <ComboboxStatus>{notice}</ComboboxStatus> : null}
          {statusText ? <ComboboxStatus>{statusText}</ComboboxStatus> : null}
        </div>
      </ComboboxPopup>
    </Combobox>
  );
}

export function BranchPickerRefItem({
  branch: refName,
  projectCwd: activeProjectCwd,
  index,
  value,
  disabled,
  onClick,
  onContextMenu,
}: {
  branch: VcsRef;
  projectCwd: string | null;
  index: number;
  value?: string;
  disabled?: boolean;
  onClick: ComponentProps<typeof ComboboxItem>["onClick"];
  onContextMenu?: ComponentProps<typeof ComboboxItem>["onContextMenu"];
}) {
  const gt = useGT();
  const itemValue = refName.name;
  const hasSecondaryWorktree =
    refName.worktreePath && activeProjectCwd && refName.worktreePath !== activeProjectCwd;
  const badge = refName.current
    ? gt({ context: "git ref badge, the checked-out branch" })`current`
    : hasSecondaryWorktree
      ? gt({ context: "git ref badge, checked out in another worktree" })`worktree`
      : refName.isRemote
        ? gt({ context: "git ref badge, a remote branch" })`remote`
        : refName.isDefault
          ? gt({ context: "git ref badge, the default branch" })`default`
          : null;
  return (
    <ComboboxItem
      disabled={disabled}
      hideIndicator
      key={itemValue}
      index={index}
      value={value ?? itemValue}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <div className="flex w-full min-w-0 items-center justify-between gap-2">
        <MiddleTruncate value={itemValue} className="flex-1" />
        {badge && <span className="shrink-0 text-3xs text-muted-foreground/45">{badge}</span>}
      </div>
    </ComboboxItem>
  );
}
