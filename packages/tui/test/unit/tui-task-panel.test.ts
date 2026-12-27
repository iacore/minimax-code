import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { TuiTaskPanel } from "../../src/tui/shell/task-panel.js";
import { TranscriptStore } from "../../src/tui/transcript/store.js";

function toolCell(
  id: string,
  title: string,
  status: "pending" | "running" | "succeeded",
  extra: { toolCallId?: string; parentToolCallId?: string } = {},
) {
  return {
    id,
    kind: "tool" as const,
    status,
    content: "{}",
    title,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...extra,
  };
}

describe("TranscriptStore.inflightPtcCount", () => {
  it("counts running child calls of a running run_code program", () => {
    const store = new TranscriptStore();
    store.upsert(toolCell("program", "run_code", "running", { toolCallId: "rc-1" }));
    store.upsert(
      toolCell("child-1", "bash", "running", { parentToolCallId: "rc-1" }),
    );
    expect(store.inflightPtcCount()).toBe(1);

    store.upsert(toolCell("child-2", "read", "pending", { parentToolCallId: "rc-1" }));
    expect(store.inflightPtcCount()).toBe(2);

    store.upsert(toolCell("child-1", "bash", "succeeded", { parentToolCallId: "rc-1" }));
    expect(store.inflightPtcCount()).toBe(1);
  });

  it("counts a running program with no visible child call as one task", () => {
    const store = new TranscriptStore();
    store.upsert(toolCell("program", "run_code", "running", { toolCallId: "rc-1" }));
    expect(store.inflightPtcCount()).toBe(1);
  });

  it("ignores settled programs and stale children under them", () => {
    const store = new TranscriptStore();
    store.upsert(toolCell("program", "run_code", "succeeded", { toolCallId: "rc-1" }));
    store.upsert(
      toolCell("child-1", "bash", "running", { parentToolCallId: "rc-1" }),
    );
    expect(store.inflightPtcCount()).toBe(0);
  });
});

describe("TuiTaskPanel PTC count", () => {
  it("shows the Tasks line and includes inflight PTC when no agent or background task exists", () => {
    const panel = new TuiTaskPanel();
    panel.setInflightPtcSource(() => 2);
    const rendered = stripVTControlCharacters(panel.render(100).join("\n"));
    expect(rendered).toContain("Tasks · 2 PTC active · /tasks details");
  });

  it("keeps the existing agent header unchanged when no PTC is in flight", () => {
    const panel = new TuiTaskPanel();
    panel.setAgentTeam({
      rootSessionId: "root",
      capturedAtMs: 1,
      summary: {
        total: 1,
        running: 1,
        waiting: 0,
        queued: 0,
        done: 0,
        failed: 0,
        stopped: 0,
      },
      members: [
        {
          sessionId: "child",
          parentSessionId: "root",
          agentName: "worker",
          task: "Do work",
          status: "running",
          phase: "tool",
          activity: "Running",
          toolCount: 1,
          startedAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    });
    const rendered = stripVTControlCharacters(panel.render(100).join("\n"));
    expect(rendered).toContain("Tasks · 1 agent active · /tasks details");
  });
});
