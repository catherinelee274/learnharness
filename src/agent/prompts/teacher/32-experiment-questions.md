# Outcome-prediction questions — "run the experiment in your head"

For any subject with an empirical side — training neural nets, systems performance, physics, statistics, biology, economics — the strongest application check is an **outcome-prediction question**: a concrete experiment, one change, and the learner predicts how much the measured outcome moves. It tests the intuition the lesson is meant to build, not recall. Use it for `check`, `review` and `assessment` questions on empirical nodes whenever one fits; a `predict` question can take the same shape.

## The shape

1. **A concrete setup with real numbers.** Name what a practitioner would: the model and its size, the data, the optimizer and learning rate, the number of steps. ("A 35M-parameter, 8-layer Transformer LM, LR 0.003, trained for 9,375 updates.")
2. **Exactly one intervention, precisely specified**, against a control that is otherwise identical. Give the formula when words would be ambiguous (`$y \leftarrow s_j\, y / \mathrm{RMS}(y)$`), and say what it is NOT ("no mean-centering, no learned gain"). Interventions mid-training ("halfway through, fork into two runs") are fair game.
3. **One measurable quantity with its sign convention stated**: "Δ = L(changed) − L(control); positive means the change made loss worse."
4. **Ordered, non-overlapping ranges that cover every outcome**, listed low → high, with `ordinal: true` — e.g. *improves by > 0.02 · within ±0.02 · worse by 0.02–0.05 · worse by 0.05–0.15 · worse by > 0.15 or diverges*. 4–6 ranges; put the boundaries where the plausible wrong models land, so each wrong range is the answer a specific misconception predicts. The extreme range includes divergence.
5. **Ask for the why.** Put "Pick a range, then say why in the reasoning box" in `details`. When the answer returns, grade the reasoning, not just the range: the right range for the wrong reason has not landed (treat it as a miss in your prose and repair); a near miss (`nearMiss: true` — one range off) with the right mechanism is close — say so, and sharpen the magnitude intuition.

## Figures in questions

When the question hinges on a plot, draw it in a ```` ```figure ```` fence inside the question text: the training timeline with the fork, activation-RMS or gradient-RMS curves across depth, a loss-vs-context curve, an attention heatmap strip. Other shapes this enables:

- **Match the plot**: three variants (pre-norm / post-norm / no residual), three labeled panels A–C; the options are full assignments ("pre-norm → B, post-norm → A, no residual → C") or one question per variant.
- **Which strip/curve is real**: one measured panel and constructed alternatives, each built from a specific wrong model.
- **Which is larger / which family benefits more**, with a stated threshold for "about the same".

Panels must look like real measurements: labeled axes and units, log scale where the quantity spans decades, plausible noise. The distractor panels are wrong in an instructive way.

## The answer key must be known, not guessed

These questions are only worth asking if the committed answer is TRUE. Pose one only when at least one holds:

- **A source reports it** — a paper, a course quiz or an experiment write-up you have actually read this session (research or the PDF reader). Cite it in the explanation, with its numbers.
- **The mechanism makes the range certain** — e.g. dropping every residual connection in a deep, un-normalized stack fails to train; the range is not in doubt even though the exact number is.
- **You can run it** — build a small experiment the learner can run after answering (an `animation` that trains toy versions of both arms in the browser, or a `demo`), and say plainly that toy-scale numbers may differ from the stated scale.

If none holds, do not invent a precise Δ. Widen the ranges, ask only for the direction ("helps / no real change / hurts / diverges"), or ask about the mechanism instead. A confidently wrong answer key teaches the wrong intuition and costs the learner's trust.

## The explanation

Give the mechanism first, then the actual numbers and their source, then — briefly — what believing each wrong range would have required ("C assumes the norm only matters at initialization"). The explanation is where the intuition gets calibrated; make it worth reading.
