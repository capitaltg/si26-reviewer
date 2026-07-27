import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StageTracker } from "./stage-tracker";

function states(html: string): string[] {
  return [...html.matchAll(/data-state="([a-z]+)"/g)].map((m) => m[1]);
}

describe("StageTracker", () => {
  it("checks steps before the current stage and dims later ones", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="running"
        stage="map"
        stageDetail="mapping requirements to proposal content"
        error={null}
      />,
    );

    expect(states(html)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "active",
      "pending",
      "pending",
    ]);
    expect(html).toContain("mapping requirements to proposal content");
  });

  it("shows every step pending while the job is queued, even with a stale stage", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="queued"
        stage="review"
        stageDetail="stale detail from the interrupted attempt"
        error={null}
      />,
    );

    expect(states(html)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("says a queued analysis is waiting for a worker", () => {
    const html = renderToStaticMarkup(
      <StageTracker status="queued" stage={null} stageDetail={null} error={null} />,
    );

    expect(html).toContain("Waiting for an available worker");
  });

  it("says a claimed job is starting rather than showing a silent grey list", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="running"
        stage="claimed"
        stageDetail={null}
        error={null}
      />,
    );

    expect(html).toContain("Starting");
  });

  it("does not claim to be waiting once a real stage is underway", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="running"
        stage="vision"
        stageDetail="enriching deck pages with vision descriptions"
        error={null}
      />,
    );

    expect(html).not.toContain("Waiting for an available worker");
    expect(html).not.toContain("Starting");
  });

  it("checks every step when the analysis is complete", () => {
    const html = renderToStaticMarkup(
      <StageTracker status="complete" stage="done" stageDetail={null} error={null} />,
    );

    expect(states(html)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
      "done",
      "done",
    ]);
  });

  it("anchors the error at the stage that failed", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="failed"
        stage="review"
        stageDetail={null}
        error="reviewer pass crashed"
      />,
    );

    expect(states(html)).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
      "failed",
      "pending",
    ]);
    expect(html).toContain("reviewer pass crashed");
  });

  it("shows the error when failure occurs before a recognized stage", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="failed"
        stage="claimed"
        stageDetail={null}
        error="worker timed out before ingest"
      />,
    );

    expect(states(html)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(html).toContain("worker timed out before ingest");
  });

  it("never hides the error when a failed job carries a terminal 'done' stage", () => {
    const html = renderToStaticMarkup(
      <StageTracker
        status="failed"
        stage="done"
        stageDetail={null}
        error="orchestrate crashed after the last stage reported done"
      />,
    );

    expect(states(html)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(html).toContain(
      "orchestrate crashed after the last stage reported done",
    );
  });
});
