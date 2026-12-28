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

describe("TuiTaskPanel session tasks", () => {
  const task = (id: number, content: string, status: "static" | "running" | "paused" | "completed") => ({
    id,
    content,
    status,
  });

  it("shows the Tasks line with a content snippet for an active textual task and no PTC", () => {
    const panel = new TuiTaskPanel();
    panel.setSessionTasksSource(() => [task(1, "fix the prompt pop", "static")]);
    const rendered = stripVTControlCharacters(panel.render(120).join("\n"));
    expect(rendered).toContain("Tasks · 1) fix the prompt pop · /tasks details");
  });

  it("counts the remaining active tasks and keeps a running task active", () => {
    const panel = new TuiTaskPanel();
    panel.setSessionTasksSource(() => [
      task(1, "first", "running"),
      task(2, "second", "static"),
      task(3, "done", "completed"),
    ]);
    const rendered = stripVTControlCharacters(panel.render(120).join("\n"));
    expect(rendered).toContain("Tasks · 1) first (+1 more) · /tasks details");
  });

  it("hides the Tasks line when every textual task is paused or completed", () => {
    const panel = new TuiTaskPanel();
    panel.setSessionTasksSource(() => [
      task(1, "paused task", "paused"),
      task(2, "finished task", "completed"),
    ]);
    const rendered = stripVTControlCharacters(panel.render(120).join("\n"));
    expect(rendered).not.toContain("Tasks");
  });

  it("collapses whitespace and caps the snippet length", () => {
    const panel = new TuiTaskPanel();
    panel.setSessionTasksSource(() => [task(4, "line one\n  line two   " + "x".repeat(60), "static")]);
    const rendered = stripVTControlCharacters(panel.render(200).join("\n"));
    expect(rendered).toContain("4) line one line two " + "x".repeat(21) + "…");
  });
});
