/**
 * MASTERY LEVELS (derived, never declared): how well each plan node is
 * held, folded from the answered teaching checks tagged with its nodeId —
 * the same "the transcript is the state" rule the plan position follows
 * (contracts/plan.ts derivePlanStatuses). Nothing is stored; every reader
 * re-derives.
 *
 * Strict by construction (levels are earned, not given):
 *
 *   0  not checked yet
 *   1  shaky — checked, but no correct answer since the last miss
 *   2  landed once — one correct check
 *   3  solid — 2+ correct checks (separate questions)
 *   4  mastered — 2+ correct, at least one of them a DELAYED recall
 *      (a `review` or `assessment` question, or a check an hour or more
 *      after the node's previous check), not just right after teaching
 *   5  passed the final assessment on top of mastered
 *
 * A miss (wrong or "I don't know") wipes the node's evidence back to 1 —
 * a failed review lowers the level and the node must be re-earned. A
 * correct answer given with stated confidence below a coin flip is a
 * lucky guess: it counts as checked, never as evidence. An ordinal near
 * miss (one range off) is treated the same way. Predictions
 * (posed before teaching) and dismissed questions feed nothing. Only
 * multiple-choice answers carry a verdict; free-recall (`explain`)
 * answers are graded in the teacher's prose and feed nothing here.
 */

import type { PlanTree } from "./contracts.ts";
import type { LhMessage } from "./native-messages.ts";

export const MASTERY_MAX = 5;
/** The level every node must reach before the final assessment. */
export const MASTERY_TARGET = 4;

export const MASTERY_LEVEL_NAMES = [
	"not checked",
	"shaky",
	"landed once",
	"solid",
	"mastered",
	"assessed",
] as const;

/** The question roles that count as evidence (a prediction precedes the
 *  teaching it gates — it is never evidence of holding the step). */
export const EVIDENCE_TYPES = ["check", "review", "assessment"] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

/** A check an hour or more after the node's previous one is a delayed
 *  recall even when the teacher called it a plain check (a resumed
 *  session). */
export const DELAYED_RECALL_MS = 60 * 60 * 1000;
/** In-lesson spacing: a node becomes due for review after this many
 *  answered checks on OTHER nodes since its own last check. */
export const REVIEW_AFTER_CHECKS = 4;
/** Across time (a session resumed later): expanding intervals per level. */
export const REVIEW_INTERVAL_MS: Readonly<Record<number, number>> = {
	2: 12 * 60 * 60 * 1000,
	3: 24 * 60 * 60 * 1000,
	4: 3 * 24 * 60 * 60 * 1000,
	5: 7 * 24 * 60 * 60 * 1000,
};
/** Stated confidence below this is a guess — never evidence. */
export const GUESS_CONFIDENCE_BELOW = 50;

export type MasteryOutcome = "correct" | "wrong" | "guess";

/** One answered teaching check, normalized from either transcript shape. */
export interface MasteryEvent {
	nodeId: string;
	type: EvidenceType;
	outcome: MasteryOutcome;
	/** Epoch ms of the answer (NaN when unknown — timing then never counts). */
	at: number;
}

export interface NodeMastery {
	level: number;
	/** Answered evidence-type checks on this node (guesses included). */
	checks: number;
	/** Epoch ms of the node's latest answered check, or null. */
	lastCheckedAt: number | null;
	/** Answered checks on OTHER nodes since this node's latest check. */
	checksSince: number;
}

export interface MasterySnapshot {
	nodes: Map<string, NodeMastery>;
	/** Nodes at levels 2–5 due a spaced review, most overdue first. */
	reviewDue: string[];
	/** Nodes at level 1: a miss is outstanding. */
	needsRepair: string[];
	/** teaching → final-assessment (every node ≥ target) → complete (all 5). */
	stage: "teaching" | "final-assessment" | "complete";
}

function evidenceType(raw: unknown): EvidenceType | null {
	if (typeof raw !== "string") return null;
	const t = raw.replace(/^["'\s]+|["'\s]+$/g, "").toLowerCase();
	return (EVIDENCE_TYPES as readonly string[]).includes(t) ? (t as EvidenceType) : null;
}

/** The verdict an answer carries — null when it carries none (dismissed,
 *  free recall, placeholder). */
export function answerOutcome(answer: unknown): MasteryOutcome | null {
	if (!answer || typeof answer !== "object") return null;
	const a = answer as { dismissed?: unknown; dontKnow?: unknown; correct?: unknown; confidence?: unknown };
	if (a.dismissed === true) return null;
	if (a.dontKnow === true) return "wrong";
	if (typeof a.correct !== "boolean") return null;
	// An ordinal near miss (one range off) is neither evidence nor a miss:
	// it counts as checked, like a guess, without wiping the node.
	if (!a.correct) return (a as { nearMiss?: unknown }).nearMiss === true ? "guess" : "wrong";
	return typeof a.confidence === "number" && a.confidence < GUESS_CONFIDENCE_BELOW ? "guess" : "correct";
}

function answeredAtMs(answer: unknown, fallback: number): number {
	const iso = (answer as { answeredAt?: unknown } | null)?.answeredAt;
	const parsed = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
	return Number.isFinite(parsed) ? parsed : fallback;
}

/** Events from the NATIVE record: teach `quiz` calls + their answer results. */
export function masteryEventsLh(messages: readonly LhMessage[]): MasteryEvent[] {
	const calls = new Map<string, { nodeId: string; type: EvidenceType }>();
	const events: MasteryEvent[] = [];
	for (const m of messages) {
		if (m.role === "assistant") {
			for (const block of m.content) {
				if (block.type !== "toolCall" || block.name !== "quiz") continue;
				const args = block.arguments as { nodeId?: unknown; type?: unknown } | undefined;
				const type = evidenceType(args?.type);
				if (typeof args?.nodeId !== "string" || !type) continue;
				calls.set(block.id, { nodeId: args.nodeId, type });
			}
		} else if (m.role === "toolResult" && !m.isError) {
			const call = calls.get(m.toolCallId);
			if (!call) continue;
			const outcome = answerOutcome(m.details);
			if (!outcome) continue;
			events.push({ ...call, outcome, at: answeredAtMs(m.details, m.timestamp) });
		}
	}
	return events;
}

/** Events from the client VIEW (tool parts carry input + the answer as output). */
export function masteryEventsFromParts(
	messages: ReadonlyArray<{ parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }> }>,
): MasteryEvent[] {
	const events: MasteryEvent[] = [];
	for (const m of messages) {
		for (const part of m.parts) {
			if (part.type !== "tool-quiz" || part.state !== "output-available") continue;
			const input = part.input as { nodeId?: unknown; type?: unknown } | undefined;
			const type = evidenceType(input?.type);
			if (typeof input?.nodeId !== "string" || !type) continue;
			const outcome = answerOutcome(part.output);
			if (!outcome) continue;
			events.push({ nodeId: input.nodeId, type, outcome, at: answeredAtMs(part.output, Number.NaN) });
		}
	}
	return events;
}

interface Evidence {
	checks: number;
	correct: number;
	delayed: boolean;
	assessed: boolean;
	lastAt: number | null;
	lastIndex: number;
}

function levelOf(e: Evidence): number {
	if (e.checks === 0) return 0;
	if (e.correct === 0) return 1;
	if (e.correct === 1) return 2;
	if (!e.delayed) return 3;
	return e.assessed ? 5 : 4;
}

/** Fold the events over the tree. `now` (epoch ms) drives the time-based
 *  review intervals; omit it for count-based spacing only. */
export function deriveMastery(tree: PlanTree, events: readonly MasteryEvent[], now?: number): MasterySnapshot {
	const ids = new Set(tree.nodes.map((n) => n.id));
	const evidence = new Map<string, Evidence>();
	let index = 0;
	for (const event of events) {
		if (!ids.has(event.nodeId)) continue;
		const e = evidence.get(event.nodeId) ?? { checks: 0, correct: 0, delayed: false, assessed: false, lastAt: null, lastIndex: -1 };
		e.checks++;
		if (event.outcome === "wrong") {
			e.correct = 0;
			e.delayed = false;
			e.assessed = false;
		} else if (event.outcome === "correct") {
			const late = e.lastAt !== null && Number.isFinite(event.at) && event.at - e.lastAt >= DELAYED_RECALL_MS;
			e.correct++;
			if (event.type !== "check" || late) e.delayed = true;
			if (event.type === "assessment") e.assessed = true;
		}
		if (Number.isFinite(event.at)) e.lastAt = event.at;
		e.lastIndex = index++;
		evidence.set(event.nodeId, e);
	}

	const nodes = new Map<string, NodeMastery>();
	const due: Array<{ id: string; overdue: number }> = [];
	const needsRepair: string[] = [];
	for (const node of tree.nodes) {
		const e = evidence.get(node.id);
		const level = e ? levelOf(e) : 0;
		const checksSince = e ? index - 1 - e.lastIndex : 0;
		nodes.set(node.id, { level, checks: e?.checks ?? 0, lastCheckedAt: e?.lastAt ?? null, checksSince });
		if (level === 1) needsRepair.push(node.id);
		if (level < 2 || !e) continue;
		// Count-based spacing inside a lesson (an assessed node is never
		// re-drilled mid-lesson), time-based expanding intervals across days.
		const byCount = level < MASTERY_MAX && checksSince >= REVIEW_AFTER_CHECKS ? checksSince / REVIEW_AFTER_CHECKS : 0;
		const interval = REVIEW_INTERVAL_MS[level];
		const byTime =
			now !== undefined && interval !== undefined && e.lastAt !== null && now - e.lastAt >= interval
				? (now - e.lastAt) / interval
				: 0;
		const overdue = Math.max(byCount, byTime);
		if (overdue > 0) due.push({ id: node.id, overdue });
	}
	due.sort((a, b) => b.overdue - a.overdue);
	const levels = [...nodes.values()].map((n) => n.level);
	const stage =
		levels.length > 0 && levels.every((l) => l >= MASTERY_MAX)
			? "complete"
			: levels.length > 0 && levels.every((l) => l >= MASTERY_TARGET)
				? "final-assessment"
				: "teaching";
	return { nodes, reviewDue: due.map((d) => d.id), needsRepair, stage };
}

const STAGE_NOTE: Record<MasterySnapshot["stage"], string> = {
	teaching: "Keep teaching. Weave in a `review` check on a reviewDue node at the next natural break, and repair needsRepair nodes before building on them.",
	"final-assessment":
		"Every node is at 4 (mastered): run the FINAL ASSESSMENT now — `assessment` questions, one per node (edge cases and transfer, not recall), plus one integrative question on the goal node.",
	complete:
		"Every node passed the final assessment: close the lesson with the summary of weakest areas (lowest margins, misses along the way) and what to review next.",
};

/** The compact model-facing snapshot riding every teaching answer. */
export function masteryForModel(tree: PlanTree, snapshot: MasterySnapshot): Record<string, unknown> {
	const levels: Record<string, number> = {};
	for (const node of tree.nodes) levels[node.id] = snapshot.nodes.get(node.id)?.level ?? 0;
	const out: Record<string, unknown> = {
		levels,
		scale: "0 not checked · 1 shaky · 2 landed once · 3 solid · 4 mastered (incl. a delayed recall) · 5 passed final assessment",
		stage: snapshot.stage,
		note: STAGE_NOTE[snapshot.stage],
	};
	if (snapshot.reviewDue.length > 0) out.reviewDue = snapshot.reviewDue.slice(0, 3);
	if (snapshot.needsRepair.length > 0) out.needsRepair = snapshot.needsRepair;
	return out;
}

/** "3 days" / "7 hours" — the resume note's gap wording. */
export function formatGap(ms: number): string {
	const hours = Math.round(ms / (60 * 60 * 1000));
	if (hours < 48) return `${Math.max(hours, 1)} hour${hours === 1 ? "" : "s"}`;
	const days = Math.round(hours / 24);
	return `${days} days`;
}
