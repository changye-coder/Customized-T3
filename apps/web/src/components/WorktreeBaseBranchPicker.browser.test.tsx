import { EnvironmentId, type VcsRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  resolvedQueries: new Set<string>(),
  refreshLocalStatus: vi.fn(),
  refs: [] as VcsRef[],
  nextCursor: null as number | null,
  loadNext: vi.fn(),
}));
const statusAtom = Atom.make<AsyncResult.AsyncResult<unknown, never>>(
  AsyncResult.initial(true),
).pipe(Atom.keepAlive);

vi.mock("../state/vcs", async (original) => {
  const actual = await original<typeof import("../state/vcs")>();
  return {
    ...actual,
    vcsEnvironment: { ...actual.vcsEnvironment, status: () => statusAtom },
  };
});

vi.mock(import("../state/use-atom-command"), () => ({
  useAtomCommand: () => mocks.refreshLocalStatus,
}));

const REFS: VcsRef[] = ["develop", "main", "origin/main", "origin/feature/main-nav"].map(
  (name) => ({
    name,
    current: false,
    isDefault: false,
    worktreePath: null,
    isRemote: name.startsWith("origin/"),
  }),
);

// Like the real hook, a pending query keeps showing the last answered query's refs.
vi.mock(import("../state/queries"), async (original) => ({
  ...(await original()),
  usePaginatedBranches: (target) => {
    const query = target.query ?? "";
    const resolved = mocks.resolvedQueries.has(query);
    const shownQuery = resolved ? query : [...mocks.resolvedQueries].at(-1);
    const refs =
      shownQuery === undefined ? [] : mocks.refs.filter((ref) => ref.name.includes(shownQuery));
    return {
      data:
        shownQuery === undefined
          ? null
          : {
              refs,
              isRepo: true,
              hasPrimaryRemote: true,
              nextCursor: mocks.nextCursor,
              totalCount: refs.length + (mocks.nextCursor === null ? 0 : 1),
            },
      refs,
      error: null,
      isPending: !resolved,
      isLoadingFirstPage: !resolved,
      isFetchingNextPage: false,
      refresh: () => {},
      loadNext: mocks.loadNext,
    };
  },
}));

import "~/index.css";
import { render } from "../../test/render";
import { appAtomRegistry, AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { WorktreeBaseBranchPicker } from "./WorktreeBaseBranchPicker";

function setup() {
  mocks.resolvedQueries = new Set([""]);
  mocks.refreshLocalStatus.mockReset();
  mocks.refs = REFS;
  mocks.nextCursor = null;
  mocks.loadNext.mockReset();
  appAtomRegistry.set(statusAtom, AsyncResult.initial(true));
}

describe("WorktreeBaseBranchPicker", () => {
  it.each([
    { keys: "{Enter}", selected: "main" },
    { keys: "{ArrowDown}{Enter}", selected: "origin/main" },
  ])(
    "$keys selects $selected when each keystroke's results arrive before the next",
    async ({ keys, selected }) => {
      setup();
      const onValueChange = vi.fn();
      const picker = () => (
        <WorktreeBaseBranchPicker
          environmentId={EnvironmentId.make("primary")}
          cwd="/repo"
          value=""
          onValueChange={onValueChange}
          startFromOrigin={false}
          onStartFromOriginChange={() => {}}
        />
      );
      await using screen = await render(picker());

      await userEvent.click(screen.getByRole("combobox"));
      let query = "";
      for (const char of "main") {
        await userEvent.type(page.getByPlaceholder("Search refs..."), char);
        query += char;
        mocks.resolvedQueries.add(query);
        await screen.rerender(picker());
      }

      await expect
        .element(page.getByRole("option", { name: "main", exact: true }))
        .toHaveAttribute("data-highlighted");
      await expect.element(page.getByText("Local branches", { exact: true })).toBeVisible();
      await expect.element(page.getByText("Remote branches", { exact: true })).toBeVisible();
      expect(page.getByRole("option").all()).toHaveLength(3);
      await userEvent.keyboard(keys);
      expect(onValueChange).toHaveBeenCalledExactlyOnceWith(selected);
    },
  );

  it("does not offer a non-matching retained ref while a search is pending", async () => {
    setup();
    const onValueChange = vi.fn();
    const picker = () => (
      <WorktreeBaseBranchPicker
        environmentId={EnvironmentId.make("primary")}
        cwd="/repo"
        value=""
        onValueChange={onValueChange}
        startFromOrigin={false}
        onStartFromOriginChange={() => {}}
      />
    );
    await using screen = await render(picker());
    await userEvent.click(screen.getByRole("combobox"));
    await expect.element(page.getByRole("option", { name: "develop" })).toBeInTheDocument();

    await userEvent.type(page.getByPlaceholder("Search refs..."), "origin/main");
    await screen.rerender(picker());

    await expect.element(page.getByRole("option", { name: "develop" })).not.toBeInTheDocument();
    await expect.element(page.getByText("Local branches", { exact: true })).not.toBeInTheDocument();
    await expect.element(page.getByText("Remote branches", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /origin\/\s*main/ }))
      .toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("origin/main");
  });

  it("loads the next page after scrolling past the local and remote headings", async () => {
    setup();
    const onValueChange = vi.fn();
    mocks.refs = [
      ...Array.from({ length: 24 }, (_, index) => ({
        name: `local-${index}`,
        current: false,
        isDefault: false,
        worktreePath: null,
      })),
      ...REFS,
    ];
    mocks.nextCursor = mocks.refs.length;
    const picker = () => (
      <WorktreeBaseBranchPicker
        environmentId={EnvironmentId.make("primary")}
        cwd="/repo"
        value=""
        onValueChange={onValueChange}
        startFromOrigin={false}
        onStartFromOriginChange={() => {}}
      />
    );
    await using screen = await render(picker());
    await userEvent.click(screen.getByRole("combobox"));

    const first = page.getByRole("option", { name: "local-0", exact: true });
    await expect.element(first).toBeVisible();
    expect(mocks.loadNext).not.toHaveBeenCalled();
    await userEvent.wheel(first, { delta: { y: 1_500 } });
    await expect.poll(() => mocks.loadNext.mock.calls.length).toBeGreaterThan(0);

    mocks.refs = [
      ...mocks.refs,
      { name: "origin/next", current: false, isDefault: false, worktreePath: null, isRemote: true },
    ];
    mocks.nextCursor = null;
    await screen.rerender(picker());
    await userEvent.click(page.getByRole("option", { name: /origin\/\s*next/ }));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("origin/next");
  });

  it("stays closed after being disabled while open", async () => {
    setup();
    const picker = (disabled: boolean) => (
      <WorktreeBaseBranchPicker
        environmentId={EnvironmentId.make("primary")}
        cwd="/repo"
        value=""
        onValueChange={() => {}}
        startFromOrigin={false}
        onStartFromOriginChange={() => {}}
        disabled={disabled}
        id="base-ref"
      />
    );
    await using screen = await render(picker(false));
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.type(page.getByPlaceholder("Search refs..."), "main");

    await screen.rerender(picker(true));
    await expect.element(page.getByPlaceholder("Search refs...")).not.toBeInTheDocument();
    await screen.rerender(picker(false));

    expect(document.getElementById("base-ref")?.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(screen.getByRole("combobox"));
    await expect.element(page.getByPlaceholder("Search refs...")).toHaveValue("");
  });

  it("reconciles refs only after the open menu's status stream has its first snapshot", async () => {
    setup();
    await using screen = await render(
      <AppAtomRegistryProvider>
        <WorktreeBaseBranchPicker
          environmentId={EnvironmentId.make("primary")}
          cwd="/repo"
          value=""
          onValueChange={() => {}}
          startFromOrigin={false}
          onStartFromOriginChange={() => {}}
        />
      </AppAtomRegistryProvider>,
    );
    await userEvent.click(screen.getByRole("combobox"));
    await expect.element(page.getByPlaceholder("Search refs...")).toBeInTheDocument();
    expect(mocks.refreshLocalStatus).not.toHaveBeenCalled();

    appAtomRegistry.set(statusAtom, AsyncResult.success({}));

    await expect
      .poll(() => mocks.refreshLocalStatus.mock.calls)
      .toEqual([[{ environmentId: "primary", input: { cwd: "/repo" } }]]);
  });
});
