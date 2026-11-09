import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
	deriveMastery,
	masteryEventsFromParts,
	masteryEventsLh,
	masteryForModel,
	type MasteryEvent,
} from "../src/core/mastery.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import { derivePlanStatusesLh } from "../src/core/contracts/plan.ts";
import { newAnswerResult, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { inputAppends, resumeReviewAppends, RESUME_REVIEW_GAP_MS } from "../src/core/input-events.ts";
import { questionNeedsReveal, quizTypeLabel, normalizeQuizType } from "../src/core/question-core.ts";
import { projectView } from "../src/core/index.ts";
import { PlanDiagram } from "../components/plan-block.tsx";

const tree: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha" },
		{ id: "b", title: "Beta" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse("2026-11-01T10:00:00Z");

function ev(nodeId: string, type: MasteryEvent["type"], outcome: MasteryEvent["outcome"], at = T0): MasteryEvent {
	return { nodeId, type, outcome, at };
}
const level = (events: MasteryEvent[], id = "a", now?: number) => deriveMastery(tree, events, now).nodes.get(id)!.level;

describe("mastery levels (derived, strict)", () => {
	it("climbs 0 → 2 → 3 → 4 → 5 only with the right evidence", () => {
		assert.equal(level([]), 0);
		assert.equal(level([ev("a", "check", "correct")]), 2);
		assert.equal(level([ev("a", "check", "correct"), ev("a", "check", "correct")]), 3, "two immediate checks cap at solid");
		assert.equal(
			level([ev("a", "check", "correct"), ev("a", "check", "correct"), ev("a", "review", "correct")]),
			4,
			"a delayed recall (review) is required for mastered",
		);
		assert.equal(
			level([ev("a", "check", "correct"), ev("a", "review", "correct"), ev("a", "assessment", "correct")]),
			5,
		);
	});

	it("a check an hour or more after the previous one counts as delayed recall", () => {
		assert.equal(level([ev("a", "check", "correct", T0), ev("a", "check", "correct", T0 + 2 * HOUR)]), 4);
		assert.equal(level([ev("a", "check", "correct", T0), ev("a", "check", "correct", T0 + 10 * 60 * 1000)]), 3);
	});

	it("a miss wipes the evidence back to shaky; a guess is never evidence", () => {
		const mastered = [ev("a", "check", "correct"), ev("a", "check", "correct"), ev("a", "review", "correct")];
		assert.equal(level([...mastered, ev("a", "review", "wrong")]), 1, "a failed review lowers the level");
		assert.equal(level([...mastered, ev("a", "review", "wrong"), ev("a", "check", "correct")]), 2);
		assert.equal(level([ev("a", "check", "guess")]), 1, "checked, but a lucky guess earns nothing");
		assert.equal(level([ev("a", "check", "correct"), ev("a", "check", "guess")]), 2);
	});

	it("schedules reviews: after enough checks elsewhere, or after the level's interval", () => {
		const events = [ev("a", "check", "correct"), ...Array.from({ length: 4 }, () => ev("b", "check", "correct"))];
		assert.deepEqual(deriveMastery(tree, events).reviewDue, ["a"], "4 checks on other nodes since a → a is due");
		assert.deepEqual(deriveMastery(tree, events.slice(0, 4)).reviewDue, [], "3 is not enough");
		const solid = [ev("a", "check", "correct", T0), ev("a", "check", "correct", T0)];
		assert.deepEqual(deriveMastery(tree, solid, T0 + 2 * HOUR).reviewDue, []);
		assert.deepEqual(deriveMastery(tree, solid, T0 + 25 * HOUR).reviewDue, ["a"], "level 3 is due after a day");
		assert.deepEqual(deriveMastery(tree, [ev("a", "check", "wrong")]).needsRepair, ["a"]);
	});

	it("stages: teaching → final-assessment (all ≥4) → complete (all 5)", () => {
		const m = (id: string) => [ev(id, "check", "correct"), ev(id, "review", "correct")];
		assert.equal(deriveMastery(tree, m("a")).stage, "teaching");
		assert.equal(deriveMastery(tree, [...m("a"), ...m("b")]).stage, "final-assessment");
		assert.equal(
			deriveMastery(tree, [...m("a"), ...m("b"), ev("a", "assessment", "correct"), ev("b", "assessment", "correct")]).stage,
			"complete",
		);
		const model = masteryForModel(tree, deriveMastery(tree, [...m("a"), ...m("b")]));
		assert.deepEqual(model.levels, { a: 4, b: 4 });
		assert.equal(model.stage, "final-assessment");
		assert.match(String(model.note), /FINAL ASSESSMENT/);
	});
});

// ── native-record fixtures ───────────────────────────────────────────────────

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
function quizCall(id: string, nodeId: string, type: string, at = T0): LhMessage {
	return {
		id: `m_${id}`, role: "assistant", api: "x", provider: "x", model: "x", usage, stopReason: "toolUse", timestamp: at,
		content: [{ type: "toolCall", id, name: "quiz", arguments: { type, nodeId, question: "q", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "A is right." } }],
	} as unknown as LhMessage;
}
function answer(id: string, correct: boolean, at = T0, extra: Record<string, unknown> = {}): LhMessage {
	const msg = newAnswerResult(id, "quiz", { kind: "quiz", questionText: "q", dontKnow: false, answers: [], correct, confidence: 70, answeredAt: new Date(at).toISOString(), ...extra });
	return { ...msg, timestamp: at } as LhMessage;
}

describe("mastery events from the transcript", () => {
	it("native record: checks/reviews count, predictions and dismissals don't", () => {
		const messages = [
			quizCall("p", "a", "predict"), answer("p", true),
			quizCall("c", "a", "check"), answer("c", true),
			quizCall("d", "a", "check"), answer("d", true, T0, { dismissed: true }),
			quizCall("r", "a", "review"), answer("r", true),
		];
		const events = masteryEventsLh(messages);
		assert.deepEqual(events.map((e) => e.type), ["check", "review"]);
		assert.equal(deriveMastery(tree, events).nodes.get("a")!.level, 4, "a check plus a delayed review = mastered");
	});

	it("view parts: the same fold over answered tool-quiz parts", () => {
		const parts = [
			{ type: "tool-quiz", state: "output-available", input: { type: "check", nodeId: "b" }, output: { correct: true, confidence: 90, answeredAt: new Date(T0).toISOString() } },
			{ type: "tool-quiz", state: "input-available", input: { type: "check", nodeId: "b" } },
		];
		const events = masteryEventsFromParts([{ parts }]);
		assert.equal(events.length, 1);
		assert.equal(deriveMastery(tree, events).nodes.get("b")!.level, 2);
	});

	it("a review question does not move the lesson's position on the map", () => {
		const statuses = derivePlanStatusesLh(tree, [quizCall("c1", "a", "check"), quizCall("c2", "b", "check"), quizCall("r", "a", "review")]);
		assert.equal(statuses.current, "b");
	});
});

describe("server wiring (inputAppends)", () => {
	it("a teaching answer carries the mastery snapshot after this answer", () => {
		const record = { messages: [quizCall("c", "a", "check")], kind: "teach", tree };
		const [result] = inputAppends(record, { type: "answer", toolCallId: "c", answer: { kind: "quiz", questionText: "q", dontKnow: false, answers: [], correct: true, confidence: 70, answeredAt: new Date().toISOString() } });
		const model = JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text);
		assert.equal(model.progress.levels.a, 2);
		assert.equal(model.progress.levels.b, 0);
		assert.equal(model.progress.stage, "teaching");
		assert.ok(model.pause, "the follow-up pause still rides along");
	});

	it("coming back after a break prepends a review-due marker naming the lapsed nodes", () => {
		const old = T0;
		const messages = [quizCall("c1", "a", "check", old), answer("c1", true, old), quizCall("c2", "a", "check", old), answer("c2", true, old)];
		const record = { messages, kind: "teach", tree };
		const now = old + 2 * 24 * HOUR;
		const marker = resumeReviewAppends(record, now);
		assert.equal(marker.length, 1);
		const m = marker[0] as { customType: string; content: string; details: { count: number } };
		assert.equal(m.customType, "review-due");
		assert.match(m.content, /\[REVIEW DUE\]/);
		assert.match(m.content, /- a \(Alpha\) — level 3/);
		assert.equal(m.details.count, 1);
		assert.deepEqual(resumeReviewAppends(record, old + RESUME_REVIEW_GAP_MS - 1), [], "no marker inside the gap");
		assert.deepEqual(resumeReviewAppends({ ...record, kind: "practice" }, now), [], "practice sessions have no plan review");
		// The marker reaches the model as user text and the transcript as a compact line.
		const llm = toLlmMessages([...messages, ...marker]);
		assert.match(JSON.stringify(llm.at(-1)), /REVIEW DUE/);
		const view = projectView([...messages, ...marker]);
		assert.ok(JSON.stringify(view).includes("data-review-due"));
	});
});

describe("question roles", () => {
	it("review and assessment arrive open and carry their own labels", () => {
		assert.equal(questionNeedsReveal("quiz", { type: "review" }, "teach"), false);
		assert.equal(questionNeedsReveal("quiz", { type: "assessment" }, "teach"), false);
		assert.equal(questionNeedsReveal("quiz", { type: "check" }, "teach"), true);
		assert.equal(quizTypeLabel(normalizeQuizType("review")), "Review");
		assert.equal(quizTypeLabel(normalizeQuizType("assessment")), "Final assessment");
		assert.equal(quizTypeLabel(normalizeQuizType("check")), "Check");
	});
});

describe("plan map pips", () => {
	it("live views draw five pips per node; the in-chat block draws none", () => {
		const levels: Record<string, number> = { a: 4, b: 1 };
		const html = renderToStaticMarkup(
			<PlanDiagram nodes={tree.nodes} edges={tree.edges} statusOf={() => "visited"} markerId="t" levelOf={(id) => levels[id] ?? 0} />,
		);
		assert.equal((html.match(/data-testid="mastery-pip"/g) ?? []).length, 10);
		assert.equal((html.match(/fill-emerald-400/g) ?? []).length, 4, "a mastered node's pips are green");
		assert.ok(html.includes('data-level="1"'));
		const mono = renderToStaticMarkup(
			<PlanDiagram nodes={tree.nodes} edges={tree.edges} statusOf={() => "visited"} markerId="t" levelOf={() => 3} monochrome />,
		);
		assert.ok(!mono.includes("mastery-pip"));
	});
});
