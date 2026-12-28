import { describe, expect, it } from "vitest";
import type { Terminal } from "../../src/tui/engine/public.js";
import type { Component } from "../../src/tui/rendering/component.js";
import {
  TUI_TRANSIENT_SECTION_ORDER,
  TuiChatLayout,
  type TuiChatLayoutParts,
} from "../../src/tui/shell/chat-layout.js";

function lines(...rows: string[]): Component {
  return {
    render: () => rows,
    invalidate: () => undefined,
  };
}

function createParts(surface: "welcome" | "conversation"): TuiChatLayoutParts {
  return {
    surface: () => surface,
    welcome: lines("welcome"),
    notice: lines("notice"),
    transcript: lines("steer-pending", "transcript-body"),
    interaction: lines(),
    activity: lines("activity-running"),
    goal: lines("goal-banner"),
    compact: lines("compact-panel"),
    tasks: lines("tasks-panel"),
    composer: lines("composer"),
    status: lines("status"),
  };
}

function fakeTerminal(rows = 24): Terminal {
  return { rows } as unknown as Terminal;
}

function assertTransientOrder(
  rendered: readonly string[],
  { includeSteer = true }: { includeSteer?: boolean } = {},
): void {
  const order = [
    ...(includeSteer ? ["steer-pending"] : []),
    "compact-panel",
    "goal-banner",
    "tasks-panel",
    "activity-running",
    "composer",
    "status",
  ];
  const indexes = order.map((marker) => rendered.findIndex((line) => line.includes(marker)));
  for (const [position, index] of indexes.entries()) {
    expect(index, order[position]).toBeGreaterThanOrEqual(0);
    if (position > 0) expect(index, order[position]).toBeGreaterThan(indexes[position - 1]!);
  }
}

describe("TuiChatLayout transient section order", () => {
  it("hard-codes [Steer, Compact, Goal, Tasks, Running, Loading] once", () => {
    expect(TUI_TRANSIENT_SECTION_ORDER).toEqual([
      "steer",
      "compact",
      "goal",
      "tasks",
      "running",
      "loading",
    ]);
  });

  it("renders conversation sections in the canonical order in document mode", () => {
    const layout = new TuiChatLayout(fakeTerminal(), createParts("conversation"), () => "document");
    assertTransientOrder(layout.render(100));
  });

  it("renders conversation sections in the canonical order in fixed mode", () => {
    const layout = new TuiChatLayout(fakeTerminal(), createParts("conversation"), () => "fixed");
    assertTransientOrder(layout.render(100));
  });

  it("renders fullscreen footer sections in the canonical order", () => {
    const layout = new TuiChatLayout(fakeTerminal(), createParts("conversation"), () => "fixed");
    // The fullscreen root's ScrollView body owns the transcript; the footer order still holds.
    assertTransientOrder(layout.fullscreenLayoutRoot.render(100), { includeSteer: false });
  });

  it("renders welcome sections in the canonical order", () => {
    const layout = new TuiChatLayout(fakeTerminal(), createParts("welcome"), () => "document");
    // The welcome surface shows no transcript, so Steer is absent while the footer order holds.
    assertTransientOrder(layout.render(100), { includeSteer: false });
  });
});
