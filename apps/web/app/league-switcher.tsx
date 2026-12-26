import { Link, useLocation } from "react-router";
import type { League } from "./leagues.server";

/** Lists active and past leagues; switching keeps the current page where the other league has it. */
export function LeagueSwitcher({ leagues, currentId }: { leagues: League[]; currentId?: string }) {
  const page = useLocation().pathname.split("/")[3];
  // A Run belongs to one league and past leagues have no Generate: those switch to the league's dashboard.
  const suffix = page === "fairness" || page === "generate" ? `/${page}` : "";
  const section = (title: string, past: boolean) => {
    const listed = leagues.filter((league) => league.past === past);
    if (!listed.length) return null;
    return (
      <>
        <h2 className="nav-heading">{title}</h2>
        <ul className="league-list">
          {listed.map((league) => (
            <li key={league.id}>
              <Link
                to={`/leagues/${league.id}${league.past && suffix === "/generate" ? "" : suffix}`}
                aria-current={league.id === currentId ? "page" : undefined}
              >
                {league.name ?? league.tucUrl}
              </Link>
            </li>
          ))}
        </ul>
      </>
    );
  };
  return (
    <nav aria-label="Leagues">
      {section("Active leagues", false)}
      {section("Past leagues", true)}
    </nav>
  );
}
