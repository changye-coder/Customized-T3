import { ProviderDriverKind } from "@t3tools/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  ProviderInstanceIcon,
  resolveProviderInstanceAcpRegistryIconUrl,
} from "./ProviderInstanceIcon";

describe("resolveProviderInstanceAcpRegistryIconUrl", () => {
  it("uses allowlisted catalog metadata and rejects untrusted overrides", () => {
    expect(
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        agentId: "kilo",
        iconUrl: "https://cdn.agentclientprotocol.com/registry/icons/kilo.svg",
      }),
    ).toBe("https://cdn.agentclientprotocol.com/registry/icons/kilo.svg");
    expect(
      resolveProviderInstanceAcpRegistryIconUrl({
        driverKind: ProviderDriverKind.make("acpRegistry"),
        agentId: "generic-agent",
        iconUrl: "https://example.com/not-official.svg",
      }),
    ).toBe("https://cdn.agentclientprotocol.com/registry/v1/latest/generic-agent.svg");
  });
});

describe("ProviderInstanceIcon", () => {
  const customIcon =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";

  it.each(["codex", "claudeAgent", "acpRegistry"])("preserves initials for %s logos", (driver) => {
    const html = renderToStaticMarkup(
      createElement(ProviderInstanceIcon, {
        driverKind: ProviderDriverKind.make(driver),
        displayName: "Dev Studio",
        accentColor: "#123456",
        acpRegistryIconUrl: "https://cdn.agentclientprotocol.com/registry/icons/kilo.svg",
        showBadge: true,
      }),
    );

    expect(html).toContain(">DS</span>");
  });

  it.each([
    { size: "compact", dotSize: "size-1.5" },
    { size: "default", dotSize: "size-2" },
  ] as const)("uses an accent dot over a $size custom logo", ({ size, dotSize }) => {
    const html = renderToStaticMarkup(
      createElement(ProviderInstanceIcon, {
        driverKind: ProviderDriverKind.make("acpRegistry"),
        displayName: "Dev Studio",
        accentColor: "#123456",
        acpRegistryIconUrl: customIcon,
        indicatorBackground: "var(--input)",
        badgeClassName: "h-3 min-w-3",
        showBadge: true,
        size,
      }),
    );

    expect(html).toContain(`src="${customIcon}"`);
    expect(html).not.toContain(">DS</span>");
    expect(html).toContain(dotSize);
    expect(html).toContain("bg-(--provider-accent)");
    expect(html).toContain('style="border-color:var(--input)"');
    expect(html).not.toContain("min-w-3");
  });

  it("leaves a custom logo clear when a sibling instance has the same driver", () => {
    const html = renderToStaticMarkup(
      createElement(ProviderInstanceIcon, {
        driverKind: ProviderDriverKind.make("acpRegistry"),
        displayName: "Dev Studio",
        acpRegistryIconUrl: customIcon,
        showBadge: true,
      }),
    );

    expect(html).toContain(`src="${customIcon}"`);
    expect(html).not.toContain(">DS</span>");
  });
});
