import { EnvironmentId, type VcsRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  resolvedQueries: new Set<string>(),
  refreshLocalStatus: vi.fn(),
  refs: [] as VcsRef[],
  nextCursor: null as number | null,
  subagentCount: undefined as number | undefined,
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
              ...(mocks.subagentCount === undefined
                ? {}
                : { subagentWorktreeCount: mocks.subagentCount }),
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
import { appAtomRegistry } from "../rpc/atomRegistry";
import { WorktreeBaseBranchPicker } from "./WorktreeBaseBranchPicker";

function setup() {
  mocks.resolvedQueries = new Set([""]);
  mocks.refreshLocalStatus.mockReset();
  mocks.refs = REFS;
  mocks.nextCursor = null;
  mocks.subagentCount = undefined;
  mocks.loadNext.mockReset();
  appAtomRegistry.set(statusAtom, AsyncResult.initial(true));
}

describe("WorktreeBaseBranchPicker", () => {
  it("folds subagent worktrees, lets the keyboard toggle them, and reopens on search", async () => {
    setup();
    const onValueChange = vi.fn();
    const subagent: VcsRef = {
      name: "worker/topic",
      current: false,
      isDefault: false,
      worktreePath: "/worktrees/topic",
      subagentWorktree: true,
    };
    mocks.refs = [...REFS, subagent];
    mocks.subagentCount = 2;
    mocks.nextCursor = 5;
    const picker = (value = "main") => (
      <WorktreeBaseBranchPicker
        environmentId={EnvironmentId.make("primary")}
        cwd="/repo"
        value={value}
        onValueChange={onValueChange}
        startFromOrigin={false}
        onStartFromOriginChange={() => {}}
      />
    );
    await using screen = await render(picker());
    const trigger = screen.getByRole("combobox");
    const search = page.getByPlaceholder("Search refs...");
    const disclosure = page.getByRole("button", { name: "Subagent worktrees (2)" });
    const option = page.getByRole("option", { name: /worker\/\s*topic/ });
    await userEvent.click(trigger);
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect.element(option).not.toBeInTheDocument();
    await userEvent.tab();
    await expect.element(disclosure).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect.element(option).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Load more" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(trigger);
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "false");
    await userEvent.type(search, "worker");
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect.element(option).toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(subagent.name);

    await screen.rerender(picker(subagent.name));
    await userEvent.click(trigger);
    await expect.element(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(option.all()).toHaveLength(1);
  });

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
});
