import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerBanner } from "./ComposerBanner";
import {
  ComposerBannerStack,
  NoticeText,
  type ComposerBannerStackItem,
} from "./ComposerBannerStack";
import { ComposerCommandMenuLayer } from "./ComposerCommandMenuLayer";
import { ComposerSurface, composerMainSurfaceClassName } from "./ComposerSurface";

function notice(title: string, group?: ComposerBannerStackItem["group"]): ComposerBannerStackItem {
  return { id: title, variant: "default", icon: <InfoIcon />, title, ...(group ? { group } : {}) };
}

it("puts machine notices first, whatever order the notices arrive in", async () => {
  await using screen = await render(
    <ComposerBannerStack items={[notice("Branch changed"), notice("Offline", "environment")]} />,
  );

  expect(screen.container.textContent).toBe("OfflineBranch changed");
});

it("leaves the next attachment its own top edge when there are no notices", async () => {
  await using screen = await render(
    <ComposerBanner.Column>
      <ComposerBannerStack items={[]} />
      <ComposerBanner.Attachment>
        <ComposerBanner.Root data-testid="drawer">Approval</ComposerBanner.Root>
      </ComposerBanner.Attachment>
    </ComposerBanner.Column>,
  );

  const surface = getComputedStyle(screen.getByTestId("drawer").element(), "::before");
  expect(surface.borderTopWidth).toBe("1px");
  expect(surface.borderTopLeftRadius).not.toBe("0px");
});

it("renders stacked notices and drawers as separate rounded cards above the composer", async () => {
  await using screen = await render(
    <div style={{ width: "32rem" }}>
      <ComposerSurface.Shell data-testid="shell">
        <ComposerSurface.Host>
          <ComposerBanner.Dock>
            <ComposerBanner.Column>
              <ComposerBannerStack
                items={[notice("Offline", "environment"), notice("Branch changed")]}
              />
              <ComposerBanner.Attachment>
                <ComposerBanner.Root data-testid="drawer">Approval</ComposerBanner.Root>
              </ComposerBanner.Attachment>
            </ComposerBanner.Column>
          </ComposerBanner.Dock>
          <div data-testid="composer" className={composerMainSurfaceClassName("h-16")}>
            Composer
          </div>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>,
  );

  const cards = Array.from(
    screen.container.querySelectorAll<HTMLElement>('[data-composer-banner-surface="attached"]'),
  );
  expect(cards).toHaveLength(3);
  const composerRect = screen.getByTestId("composer").element().getBoundingClientRect();

  for (const card of cards) {
    const style = getComputedStyle(card, "::before");
    expect(style.borderTopWidth).toBe("1px");
    expect(style.borderBottomWidth).toBe("1px");
    expect(style.borderTopLeftRadius).toBe("16px");
    expect(style.borderBottomLeftRadius).toBe("16px");
    const rect = card.getBoundingClientRect();
    expect(rect.left).toBeCloseTo(composerRect.left, 1);
    expect(rect.width).toBeCloseTo(composerRect.width, 1);
  }

  for (let index = 0; index < cards.length - 1; index += 1) {
    const gap =
      cards[index + 1]!.getBoundingClientRect().top - cards[index]!.getBoundingClientRect().bottom;
    expect(gap).toBeCloseTo(8, 1);
  }

  const dockGap = composerRect.top - cards.at(-1)!.getBoundingClientRect().bottom;
  expect(dockGap).toBeCloseTo(8, 1);
  expect(getComputedStyle(screen.getByTestId("shell").element(), "::before").display).toBe("none");
});

it("positions the command menu layer full-width above the composer with a floating gap", async () => {
  const composer = document.createElement("div");
  composer.dataset.chatComposerForm = "true";
  composer.style.cssText = "position:fixed;left:40px;bottom:24px;width:480px;height:80px";
  document.body.append(composer);
  using _composer = { [Symbol.dispose]: () => composer.remove() };

  await using _screen = await render(
    <ComposerCommandMenuLayer anchor={composer}>
      <div data-testid="menu" style={{ height: 120 }} />
    </ComposerCommandMenuLayer>,
  );

  const layer = document.querySelector<HTMLElement>('[data-composer-drawer-layer="true"]')!;
  const composerRect = composer.getBoundingClientRect();
  const layerRect = layer.getBoundingClientRect();
  expect(layerRect.left).toBeCloseTo(composerRect.left, 1);
  expect(layerRect.width).toBeCloseTo(composerRect.width, 1);
  expect(composerRect.top - layerRect.bottom).toBeCloseTo(8, 1);
});

function noticeRow(width: string, children: ReactNode) {
  return (
    <div data-testid="row" className="flex items-center gap-1.5" style={{ width }}>
      <NoticeText detailsLabel="Show details" className="min-w-0 truncate">
        {children}
      </NoticeText>
    </div>
  );
}

it("leaves out the details button when only a link's hit area reaches past the text", async () => {
  // Phones lay out in device pixels, so a range can measure one float32 step (2^-17 px at
  // this size) wider than its element. Headless Chromium's rects agree exactly.
  const rangeRect = Range.prototype.getBoundingClientRect;
  using _rangeRect = vi
    .spyOn(Range.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Range) {
      const rect = rangeRect.call(this);
      return new DOMRect(rect.x, rect.y, rect.width + 2 ** -17, rect.height);
    });
  // The flicker is a details button that mounts and then unmounts, so record every insertion.
  const inserted: Node[] = [];
  using observing = new DisposableStack();
  const mutations = new MutationObserver((records) =>
    inserted.push(...records.flatMap((record) => [...record.addedNodes])),
  );
  mutations.observe(document.body, { childList: true, subtree: true });
  observing.defer(() => mutations.disconnect());
  await using screen = await render(
    noticeRow(
      "20rem",
      <>
        Needs input{" "}
        <button type="button" className="relative after:absolute after:-inset-x-10 after:inset-y-0">
          Review
        </button>
      </>,
    ),
  );

  await expect.element(screen.getByText("Review")).toBeVisible();
  const details = [
    ...inserted,
    ...mutations.takeRecords().flatMap((record) => [...record.addedNodes]),
  ].filter(
    (node) =>
      node instanceof Element &&
      (node.matches('[aria-label="Show details"]') ||
        node.querySelector('[aria-label="Show details"]')),
  );
  expect(details).toEqual([]);
});

it("shows the details button while text or nested text is cut, until it fits again", async () => {
  await using screen = await render(noticeRow("4rem", "Waiting on a subagent with a long name"));
  const details = screen.getByRole("button", { name: "Show details" });
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Ready"));
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(noticeRow("4rem", "Waiting on a subagent with a long name"));
  await expect.element(details).toBeInTheDocument();

  screen.getByTestId("row").element().style.width = "40rem";
  await expect.element(details).not.toBeInTheDocument();

  await screen.rerender(
    noticeRow(
      "40rem",
      <span className="inline-block max-w-16 truncate align-bottom">A long nested name</span>,
    ),
  );
  await expect.element(details).toBeInTheDocument();

  await screen.rerender(
    <ComposerBanner.Root>
      {noticeRow("4rem", "Waiting on a subagent with a long name")}
    </ComposerBanner.Root>,
  );
  await expect.element(details).toBeInTheDocument();
  await screen.rerender(<ComposerBanner.Root>{noticeRow("4rem", "Ready")}</ComposerBanner.Root>);
  await expect.element(details).not.toBeInTheDocument();
});

it("opens the details of a long notice right above its button", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const script = Array.from({ length: 400 }, (_, line) => `echo "line ${line}"`).join("\n");
  const container = document.createElement("div");
  container.style.cssText = "position: fixed; bottom: 4rem; right: 4rem;";
  await using screen = await render(noticeRow("40rem", script), { container });
  const details = screen.getByRole("button", { name: "Show details" });
  await userEvent.hover(details);
  const popup = page.getByLabelText("Notice details");
  await expect.element(popup).toBeVisible();

  // A positioner sized to the unscrolled text flips beside the button and covers it.
  await vi.waitFor(() => {
    const gap =
      details.element().getBoundingClientRect().top -
      popup.element().getBoundingClientRect().bottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(8);
  });
});
