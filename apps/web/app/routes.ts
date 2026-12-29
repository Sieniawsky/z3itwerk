import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("login", "routes/login.tsx"),
  route("logout", "routes/logout.ts"),
  route("warm", "routes/warm.ts"),
  route("leagues", "routes/leagues.tsx"),
  // Every page under a league is scoped to it, with the league switcher above.
  route("leagues/:leagueId", "routes/league-layout.tsx", [
    index("routes/league.tsx"),
    route("fairness", "routes/fairness.tsx"),
    route("generate", "routes/generate.tsx"),
    route("runs/:runId", "routes/review.tsx"),
    route("weeks/:week", "routes/week.tsx"),
    route("backtests", "routes/backtests.tsx"),
    route("backtests/:backtestId", "routes/backtest.tsx"),
    // A Backtest Seed's weeks and season in the same Review and Fairness views as live ones.
    route("backtests/:backtestId/seeds/:seed/weeks/:week", "routes/review.tsx", { id: "backtest-week" }),
    route("backtests/:backtestId/seeds/:seed/fairness", "routes/fairness.tsx", { id: "backtest-fairness" }),
  ]),
] satisfies RouteConfig;
