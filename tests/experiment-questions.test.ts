import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import {
	buildAnswer,
	compactAnswerForModel,
	quizDisplayOptions,
	quizInputProblems,
	quizInputObject,
	type QuestionData,
} from "../src/core/question-core.ts";
import { answerOutcome } from "../src/core/mastery.ts";

const bins = [
	{ label: "Improves by > 0.02", value: "a" },
	{ label: "Within ±0.02", value: "b" },
	{ label: "Worse by 0.02–0.05", value: "c" },
	{ label: "Worse by 0.05–0.15", value: "d" },
	{ label: "Worse by > 0.15 or diverges", value: "e" },
];

function ordinalQuestion(correct: string): QuestionData {
	return {
		id: "call_1",
		kind: "quiz",
		questionType: "check",
		question: "Pin the residual RMS halfway through training — how much does final loss change?",
		mode: "single-select",
		options: quizDisplayOptions(bins, "call_1", true),
		ordinal: true,
		correctIndices: [bins.findIndex((b) => b.value === correct) + 1],
		explanation: "…",
		createdAt: new Date().toISOString(),
	};
}

describe("ordinal (range) questions", () => {
	it("keep the author's low → high order instead of shuffling", () => {
		assert.deepEqual(quizDisplayOptions(bins, "call_1", true).map((o) => o.value), ["a", "b", "c", "d", "e"]);
		const shuffled = ["call_1", "call_2", "call_3"].map((id) => quizDisplayOptions(bins, id, undefined).map((o) => o.value).join(""));
		assert.ok(shuffled.some((order) => order !== "abcde"), "ordinary quizzes still shuffle");
	});

	it("grade a pick one range away as a near miss, and only that", () => {
		const qd = ordinalQuestion("d");
		const near = buildAnswer(qd, { values: ["c"], confidence: 70 });
		assert.equal(near.correct, false);
		assert.equal(near.nearMiss, true);
		assert.equal(compactAnswerForModel(near).nearMiss, true, "the teacher sees the near miss");
		assert.equal(buildAnswer(qd, { values: ["e"], confidence: 70 }).nearMiss, true);
		assert.equal(buildAnswer(qd, { values: ["b"], confidence: 70 }).nearMiss, undefined, "two ranges off is a miss");
		assert.equal(buildAnswer(qd, { values: ["d"], confidence: 70 }).nearMiss, undefined, "correct is not a near miss");
		assert.equal(buildAnswer(qd, { dontKnow: true }).nearMiss, undefined);
		const plain = { ...qd, ordinal: undefined };
		assert.equal(buildAnswer(plain, { values: ["c"], confidence: 70 }).nearMiss, undefined, "non-ordinal: no partial credit");
	});

	it("a near miss is neither mastery evidence nor a wipe", () => {
		const qd = ordinalQuestion("d");
		assert.equal(answerOutcome(buildAnswer(qd, { values: ["c"], confidence: 70 })), "guess");
		assert.equal(answerOutcome(buildAnswer(qd, { values: ["a"], confidence: 70 })), "wrong");
	});

	it("are single-select by contract, and the schema declares the field", () => {
		assert.deepEqual(quizInputProblems({ options: bins, correctAnswer: "d", ordinal: true }), []);
		const problems = quizInputProblems({ options: bins, correctAnswer: ["c", "d"], multiSelect: true, ordinal: true });
		assert.ok(problems.some((p) => /ordinal ranges are single-select/.test(p)));
		assert.ok("ordinal" in quizInputObject.properties);
	});
});

describe("teacher doctrine for outcome-prediction questions", () => {
	it("ships the prompt chunk and the figure fence guidance", () => {
		const doctrine = readFileSync("src/agent/prompts/teacher/32-experiment-questions.md", "utf8");
		assert.match(doctrine, /ordinal: true/);
		assert.match(doctrine, /answer key must be known/i);
		assert.match(readFileSync("src/agent/prompts/teacher/50-demos.md", "utf8"), /```figure fences/);
	});
});
