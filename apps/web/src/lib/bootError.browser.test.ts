import { expect, it, vi } from "vite-plus/test";

import { showBootError } from "./bootError";

it("offers J3 Code releases and issue reporting when desktop startup fails", () => {
  const shell = document.createElement("div");
  shell.id = "boot-shell";
  document.body.append(shell);
  using _cleanup = {
    [Symbol.dispose]() {
      shell.remove();
      vi.unstubAllGlobals();
      sessionStorage.removeItem("t3code:boot-failed-at");
    },
  };
  using _error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("desktopBridge", {
    onUpdateState: () => {},
    getUpdateState: () => Promise.resolve(undefined),
  });

  showBootError(new Error("Boot failed"));

  expect(shell.querySelector("h1")?.textContent).toBe("J3 Code failed to start");
  const links = [...shell.querySelectorAll("a")];
  expect(links[0]?.href).toBe("https://github.com/changye-coder/Customized-T3/releases");
  const issueHref = links[1]?.href;
  expect(issueHref).toBeDefined();
  const issue = new URL(issueHref!);
  expect(issue.origin + issue.pathname).toBe(
    "https://github.com/changye-coder/Customized-T3/issues/new",
  );
  expect(issue.searchParams.get("title")).toBe("J3 Code failed to start");
});
