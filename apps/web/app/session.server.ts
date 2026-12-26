import { createCookieSessionStorage } from "react-router";

const month = 60 * 60 * 24 * 30;

export function sessionStorage(secret: string) {
  return createCookieSessionStorage({
    cookie: {
      name: "__session",
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secrets: [secret],
      secure: process.env.NODE_ENV === "production",
      maxAge: month,
    },
  });
}

export async function readAuthenticated(request: Request, secret: string): Promise<boolean> {
  const session = await sessionStorage(secret).getSession(request.headers.get("Cookie"));
  return session.get("authenticated") === true;
}

export async function commitAuthenticated(secret: string): Promise<string> {
  const storage = sessionStorage(secret);
  const session = await storage.getSession();
  session.set("authenticated", true);
  return storage.commitSession(session);
}

export async function destroyAuthenticated(request: Request, secret: string): Promise<string> {
  const storage = sessionStorage(secret);
  return storage.destroySession(await storage.getSession(request.headers.get("Cookie")));
}
