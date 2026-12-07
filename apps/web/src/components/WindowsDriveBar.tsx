import { useGT } from "gt-react";
import { HardDriveIcon } from "lucide-react";

import { Button } from "./ui/button";
import { cn } from "../lib/utils";

function activeWindowsDriveOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = /^([a-zA-Z]):/.exec(value.trim());
  return match?.[1] ? `${match[1].toUpperCase()}:\\` : null;
}

export function WindowsDriveBar(props: {
  readonly drives: ReadonlyArray<string>;
  readonly currentPath: string | null | undefined;
  readonly onSelectDrive: (drive: string) => void;
  readonly preserveFocus?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  if (props.drives.length === 0) return null;
  const activeDrive = activeWindowsDriveOf(props.currentPath);

  return (
    <div
      role="group"
      aria-label={gt`Drives`}
      className={cn(
        "flex flex-wrap items-center gap-1 border-b border-border/60 px-3 py-1.5",
        props.className,
      )}
    >
      <HardDriveIcon className="me-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {props.drives.map((drive) => {
        const isActive = activeDrive !== null && drive.toUpperCase() === activeDrive;
        return (
          <Button
            key={drive}
            type="button"
            size="micro"
            variant={isActive ? "secondary" : "ghost-muted"}
            aria-pressed={isActive}
            onMouseDown={
              props.preserveFocus
                ? (event) => {
                    event.preventDefault();
                  }
                : undefined
            }
            onClick={() => props.onSelectDrive(drive)}
          >
            {drive}
          </Button>
        );
      })}
    </div>
  );
}
