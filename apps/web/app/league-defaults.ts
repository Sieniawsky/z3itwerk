// Shared by the add-league form and its server-side validation.
export const leagueDefaults = {
  teamCount: 30,
  fieldCount: 3,
  timeslots: ["19:00", "20:00", "21:00", "22:00", "23:00"],
  blowoutThreshold: 7,
  ratingWindow: 150,
} as const;
