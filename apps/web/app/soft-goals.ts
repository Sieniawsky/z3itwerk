import type { Weights } from "@z3itwerk/schema";

/** The Soft goals in priority order, as the Generate and Review pages label them. */
export const softGoals: Array<[keyof Weights, string]> = [
  ["manualConstraints", "Soft manual constraints"],
  ["lateBalance", "10pm + 11pm balance"],
  ["timeslotBalance", "7, 8 and 9pm balance"],
  ["ratingDifference", "Rating difference"],
  ["rematches", "Rematches"],
  ["consecutiveLateOrEarly", "Late or early in consecutive weeks"],
  ["fieldBalance", "Field balance"],
];

/** The Schedule score's sub-scores, in the order the score weighs them. */
export const subScores = [
  ["lateBalance", "10pm + 11pm balance"],
  ["timeslotBalance", "7, 8 and 9pm balance"],
  ["ratingCloseness", "Rating closeness"],
  ["rematches", "Rematches"],
  ["fieldBalance", "Field balance"],
] as const;

export const maxWeight = 10;

/** Slider weights multiply each goal's built-in unit (solver UNIT), so equal sliders do not mean equal pull. */
export const weightHint = `5 keeps each goal's built-in priority, 10 doubles it, 0 ignores it. Goals differ in strength at equal values and are listed strongest first.`;

/** Reads the form's `weight.<goal>` inputs over `base`, keeping a goal whose input is blank or missing. */
export function readWeights(form: FormData, base: Weights): Weights | { error: string } {
  const weights = { ...base };
  for (const [goal] of softGoals) {
    const value = String(form.get(`weight.${goal}`) ?? "").trim();
    if (value === "") continue;
    if (!/^\d+$/.test(value) || Number(value) > maxWeight) {
      return { error: `Each weight must be a whole number from 0 to ${maxWeight}.` };
    }
    weights[goal] = Number(value);
  }
  return weights;
}
