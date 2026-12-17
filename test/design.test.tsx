import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { AiBadge, Confirmation, DetailPanel, ItemList, WorkspaceShell } from "../ui/components/Workspace";
import { createQueryScope } from "../ui/components/queries";

test("workspace components label AI, density, details and confirmation controls", () => {
  const html = renderToStaticMarkup(
    <WorkspaceShell density="compact">
      <AiBadge />
      <ItemList label="Agents"><li>QA</li></ItemList>
      <DetailPanel title="Scope"><p>Project</p></DetailPanel>
      <Confirmation title="Discard draft?" trigger="Discard" confirm="Discard draft" onConfirm={vi.fn()}>
        This change cannot be undone.
      </Confirmation>
    </WorkspaceShell>
  );
  expect(html).toContain('data-density="compact"');
  expect(html).toContain('aria-label="Agents"');
  expect(html).toContain(">AI<");
  expect(html).toContain("<dialog");
  expect(html).toContain("Discard draft");
  expect(html).toContain("Scope");
});

test("switching scope clears derived totals and prevents stale async data from returning", async () => {
  const scope = createQueryScope();
  const previous = scope.current;
  previous.setQueryData(["total"], 4);
  let resolve!: (value: string) => void;
  const pending = previous.fetchQuery({
    queryKey: ["issue"],
    queryFn: () => new Promise<string>(done => { resolve = done; })
  }).catch(() => undefined);
  const next = scope.reset();
  resolve("previous issue");
  await pending;
  expect(next).not.toBe(previous);
  expect(next).toBe(scope.current);
  expect(previous.getQueryCache().getAll()).toHaveLength(0);
  expect(next.getQueryData(["total"])).toBeUndefined();
  expect(next.getQueryData(["issue"])).toBeUndefined();
});
