import { thirtyTeamProblem, thirtyTeamResult } from "@z3itwerk/schema";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRoutesStub } from "react-router";
import { beforeAll, describe, expect, it } from "vitest";
import { hashPassword } from "../app/password.server";
import { action as login } from "../app/routes/login";
import SchedulePage, { action, loader } from "../app/routes/schedule";

const databaseUrl = "postgres://postgres:password@127.0.0.1:5432/z3itwerk";
const sessionSecret = "test-session-secret-not-for-production";
const password = "open-sesame";

function callArgs(request: Request) {
  return { request };
}

function loginRequest(value: string): Request {
  return new Request("http://localhost/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ password: value }),
  });
}

describe("scheduler session and schedule", () => {
  let passwordHash = "";

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  function deps(solve?: (problem: typeof thirtyTeamProblem) => Promise<typeof thirtyTeamResult>) {
    return {
      databaseUrl,
      passwordHash,
      sessionSecret,
      solve: solve ?? (async () => thirtyTeamResult),
      startSync: async () => undefined,
    };
  }

  it("sends an anonymous visitor to the login page", async () => {
    const response = await loader(callArgs(new Request("http://localhost/")), deps());
    if (!(response instanceof Response)) throw new Error("expected a redirect");
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/login");
  });

  it("rejects the wrong password without starting a session", async () => {
    const response = await login(callArgs(loginRequest("nope")), deps());
    expect(response).not.toBeInstanceOf(Response);
    if (response instanceof Response) return;
    expect(response.init?.status).toBe(401);
    expect(response.data).toEqual({ error: "Wrong password" });
  });

  it("keeps a signed-in session across visits", async () => {
    const signedIn = await login(callArgs(loginRequest(password)), deps());
    if (!(signedIn instanceof Response)) throw new Error("expected a session");
    const setCookie = signedIn.headers.get("Set-Cookie");
    expect(setCookie).toContain("Max-Age=2592000");
    const cookie = setCookie?.split(";")[0] ?? "";

    const home = await loader(
      callArgs(new Request("http://localhost/", { headers: { cookie } })),
      deps(),
    );
    expect(home).toEqual({ ready: true });
  });

  it("shows the 15-game grid returned by the engine", async () => {
    const signedIn = await login(callArgs(loginRequest(password)), deps());
    if (!(signedIn instanceof Response)) throw new Error("expected a session");
    const cookie = signedIn.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const received: unknown[] = [];
    const engine = deps(async (problem) => {
      received.push(problem);
      return thirtyTeamResult;
    });

    const schedule = await action(
      callArgs(
        new Request("http://localhost/", {
          method: "POST",
          headers: { cookie },
        }),
      ),
      engine,
    );
    expect(received).toEqual([thirtyTeamProblem]);
    expect(schedule).toEqual(thirtyTeamResult);

    const Stub = createRoutesStub([
      {
        path: "/",
        Component: SchedulePage,
        loader: () => ({ ready: true }),
        action: () => schedule,
      },
    ]);
    const user = userEvent.setup();
    render(<Stub initialEntries={["/"]} />);
    await user.click(await screen.findByRole("button", { name: "Generate schedule" }));

    expect(await screen.findByRole("cell", { name: "Team 1 vs Team 2" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Team 29 vs Team 30" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell")).toHaveLength(15);
  });
});
