import {
  PROVIDER_CUSTOM_ICON_MAX_CHARS,
  resolveCustomProviderIconDataUrl,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ImagePlusIcon, RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const TARGET_ICON_SIZES = [64, 48, 32] as const;

async function rasterizeProviderIconFile(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("Image file is too large (max 2 MB).");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not decode the selected image."));
      element.src = objectUrl;
    });
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error("Image has empty dimensions.");
    }

    for (const size of TARGET_ICON_SIZES) {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (context === null) {
        throw new Error("Canvas rendering is unavailable.");
      }
      const scale = Math.min(size / sourceWidth, size / sourceHeight);
      const drawWidth = Math.max(1, Math.round(sourceWidth * scale));
      const drawHeight = Math.max(1, Math.round(sourceHeight * scale));
      const offsetX = Math.floor((size - drawWidth) / 2);
      const offsetY = Math.floor((size - drawHeight) / 2);
      context.clearRect(0, 0, size, size);
      context.drawImage(image, offsetX, offsetY, drawWidth, drawHeight);
      const encoded = canvas.toDataURL("image/png");
      const validated = resolveCustomProviderIconDataUrl(encoded);
      if (validated !== null && validated.length <= PROVIDER_CUSTOM_ICON_MAX_CHARS) {
        return validated;
      }
    }
    throw new Error("Processed icon exceeded the size limit.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function ProviderCustomIconPicker(props: {
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly accentColor?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly effectiveIconUrl?: string | undefined;
  readonly customIconUrl?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly onChange: (nextCustomIconUrl: string | undefined) => void | Promise<unknown>;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const handleFileChange = async (file: File | undefined) => {
    if (!file || props.disabled || busy) return;
    setBusy(true);
    const result = await rasterizeProviderIconFile(file).then(
      (dataUrl) => ({ ok: true as const, dataUrl }),
      (error) => ({
        ok: false as const,
        message: error instanceof Error ? error.message : gt`Could not read image.`,
      }),
    );
    setBusy(false);
    if (!result.ok) {
      toastManager.add({
        type: "error",
        title: gt`Could not set custom icon`,
        description: result.message,
      });
      return;
    }
    await props.onChange(result.dataUrl);
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon,.ico"
        className="hidden"
        disabled={props.disabled || busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          void handleFileChange(file);
        }}
      />
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/30">
        <ProviderInstanceIcon
          driverKind={props.driverKind}
          displayName={props.displayName}
          accentColor={props.accentColor}
          acpRegistryAgentId={props.acpRegistryAgentId}
          acpRegistryIconUrl={props.customIconUrl ?? props.effectiveIconUrl}
          iconClassName="size-4 text-foreground/80"
        />
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={props.disabled || busy}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlusIcon />
        {props.customIconUrl ? <T>Change icon</T> : <T>Upload icon</T>}
      </Button>
      {props.customIconUrl ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={props.disabled || busy}
          onClick={() => void props.onChange(undefined)}
        >
          <RotateCcwIcon />
          <T>Reset</T>
        </Button>
      ) : null}
    </div>
  );
}
