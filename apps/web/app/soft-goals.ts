import type { Weights } from "@z3itwerk/schema";

/** The Soft goals in priority order, as the Generate and Review pages label them. */
export const softGoals: Array<[keyof Weights, string]> = [
  ["lateBalance", "10pm + 11pm balance"],
  ["timeslotBalance", "7, 8 and 9pm balance"],
  ["ratingDifference", "Rating difference"],
  ["rematches", "Rematches"],
  ["consecutiveLateOrEarly", "Late or early in consecutive weeks"],
  ["fieldBalance", "Field balance"],
  ["manualConstraints", "Soft manual constraints"],
];

export const maxWeight = 10;
