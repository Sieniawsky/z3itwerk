import { beforeAll, describe, expect, it } from "vitest";
import type { AppDeps } from "../app/deps.server";
import { hashPassword } from "../app/password.server";
import { action as login } from "../app/routes/login";
import { loader } from "../app/routes/home";
import { action as logout } from "../app/routes/logout";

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

describe("scheduler session", () => {
  let passwordHash = "";

  beforeAll(async () => {
    passwordHash = await hashPassword(password);
  });

  function deps(): AppDeps {
    return {
      databaseUrl,
      passwordHash,
      sessionSecret,
      startSync: async () => undefined,
      startRun: async () => undefined,
      startBacktest: async () => undefined,
      startCheck: async () => undefined,
      score: async () => {
        throw new Error("not scored here");
      },
    };
  }

  it("sends an anonymous visitor to the login page", async () => {
    const response = await loader(callArgs(new Request("http://localhost/")), deps());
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
    expect(home.headers.get("Location")).toBe("/leagues");
  });

  it("signs out, so the next visit goes back to the login page", async () => {
    const signedIn = await login(callArgs(loginRequest(password)), deps());
    if (!(signedIn instanceof Response)) throw new Error("expected a session");
    const cookie = signedIn.headers.get("Set-Cookie")?.split(";")[0] ?? "";

    const out = await logout(callArgs(new Request("http://localhost/logout", { method: "POST", headers: { cookie } })), deps());
    expect(out.headers.get("Location")).toBe("/login");
    const cleared = out.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const home = await loader(callArgs(new Request("http://localhost/", { headers: { cookie: cleared } })), deps());
    expect(home.headers.get("Location")).toBe("/login");
  });
});
