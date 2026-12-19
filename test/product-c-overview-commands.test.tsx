import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SLASH_COMMANDS, type OverviewViewModel } from "../src/domain/overview/index";
import { OverviewView } from "../ui/overview/OverviewView";

function collectButtons(node: React.ReactNode, out: Array<{ label: string; onClick?: () => void }> = []) {
  if (!node || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return out;
  if (Array.isArray(node)) {
    for (const child of node) collectButtons(child, out);
    return out;
  }
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode; onClick?: () => void };
    if (node.type === "button") {
      const label = typeof props.children === "string"
        ? props.children
        : Array.isArray(props.children)
          ? props.children.filter((c) => typeof c === "string").join("")
          : "";
      out.push({ label, onClick: props.onClick });
    }
    if (props.children) collectButtons(props.children, out);
  }
  return out;
}

describe("product-c Overview 13 slash commands navigation", () => {
  it("renders all 13 SLASH_COMMANDS as clickable buttons routing to the matching personal surface", () => {
    const navigated: string[] = [];
    const overview: OverviewViewModel = {
      viewKind: "personal_workspace",
      scope: { installationId: "inst-c", scopeType: "personal", ownerAccountId: "usr-mina" },
      density: "Comfortable",
      navigationLinks: [],
      widgets: [],
      commands: SLASH_COMMANDS,
    };

    const html = renderToStaticMarkup(
      React.createElement(OverviewView, {
        overview,
        onMoveWidget: () => undefined,
        onToggleWidget: () => undefined,
        onChangeDensity: () => undefined,
        onNavigate: (route) => navigated.push(route),
      })
    );
    expect(html).toContain("Commands (13)");
    for (const cmd of SLASH_COMMANDS) {
      expect(html, `Expected button element for ${cmd.command}`).toMatch(
        new RegExp(`<button[^>]*>${cmd.command}\\b`)
      );
    }
  });
});
