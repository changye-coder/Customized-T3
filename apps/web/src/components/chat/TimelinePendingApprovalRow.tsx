import {
  APPROVAL_KIND_LABELS,
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
  PUSH_HOOKS_APPROVAL_LABEL,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import { msg, T, useMessages, type Msg } from "gt-react";
import { ShieldIcon } from "lucide-react";
import { memo, use } from "react";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ApprovalText } from "./ApprovalText";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";
import { ToolActivityIconView, type WorkEntryIconName } from "./TimelineToolActivityIcon";
import { TimelineRowCtx } from "./timelineRowContext";

const APPROVAL_PRESENTATION = {
  command: {
    icon: "terminal",
    detailLabel: msg({ context: "noun, shell command awaiting approval" })`Command`,
  },
  "file-change": {
    icon: "square-pen",
    detailLabel: msg("File change"),
  },
  "file-read": { icon: "eye", detailLabel: msg("File to read") },
  permission: {
    icon: "wrench",
    detailLabel: msg("Permission request"),
  },
  "mcp-elicitation": {
    icon: "hammer",
    detailLabel: msg("App access request"),
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { icon: WorkEntryIconName; detailLabel: string | Msg }
>;

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  const m = useMessages();
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const { pushHooks } = approval;
  const label = pushHooks ? PUSH_HOOKS_APPROVAL_LABEL : APPROVAL_KIND_LABELS[approval.requestKind];
  const canRespond = approval.responseCapability === "live";
  return (
    <div
      role="group"
      aria-label={m(label)}
      data-v2-item-type="approval_request"
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-warning/45 bg-warning-surface/25 px-3.5 py-3 shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden
            className="grid size-7 shrink-0 place-items-center rounded-md bg-warning-surface text-warning-foreground"
          >
            <ToolActivityIconView
              icon={undefined}
              fallbackName={pushHooks ? "terminal" : presentation.icon}
              className="size-4"
              muted={false}
            />
          </span>
          <div className="min-w-0 wrap-anywhere">
            <div className="text-sm font-semibold text-foreground">{m(label)}</div>
            {approval.appName ? (
              <div className="text-xs text-muted-foreground">{approval.appName}</div>
            ) : null}
          </div>
        </div>
        {canRespond ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-warning-surface px-2 py-1 text-xs font-medium text-warning-foreground">
            <ShieldIcon aria-hidden className="size-3 shrink-0" />
            <T>Waiting for approval</T>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 bg-background/80 px-3 py-2 text-sm">
        {pushHooks ? (
          <>
            <p className="text-foreground select-text wrap-anywhere">
              {m(PUSH_HOOKS_APPROVAL_QUESTION)}
            </p>
            <PushHooksApprovalDetails pushHooks={pushHooks} />
          </>
        ) : (
          <ApprovalText text={approval.detail || m(label)} label={m(presentation.detailLabel)} />
        )}
        {approval.reason ? (
          <p className="text-xs text-muted-foreground select-text wrap-anywhere">
            {approval.reason}
          </p>
        ) : null}
      </div>
      {!canRespond || onRespondToApproval || approval.fullAccessOverride ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {!canRespond ? (
            <p className="text-warning-foreground">
              <T>Provider process is gone. Interrupt or restart the run to respond.</T>
            </p>
          ) : onRespondToApproval ? (
            <ComposerPendingApprovalActions
              presentation="card"
              requestId={approval.requestId}
              disabled={!canOperateThread}
              isResponding={respondingRequestIds.includes(approval.requestId)}
              canRespond={canRespond}
              options={approval.options}
              onRespondToApproval={onRespondToApproval}
            />
          ) : null}
          {approval.fullAccessOverride ? (
            <Popover>
              <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </PopoverTrigger>
              <PopoverPopup
                aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                tooltipStyle
                side="top"
                className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </PopoverPopup>
            </Popover>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
