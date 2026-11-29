import { Form, data, redirect, useActionData } from "react-router";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { verifyPassword } from "../password.server";
import { commitAuthenticated } from "../session.server";

export async function action(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  const form = await args.request.formData();
  const password = String(form.get("password") ?? "");
  if (!(await verifyPassword(password, resolved.passwordHash))) {
    return data({ error: "Wrong password" }, { status: 401 });
  }
  return redirect("/", {
    headers: { "Set-Cookie": await commitAuthenticated(resolved.sessionSecret) },
  });
}

export default function LoginPage() {
  const result = useActionData<typeof action>();
  const error = result && "error" in result ? result.error : null;
  return (
    <main>
      <h1>Sign in</h1>
      <Form method="post">
        <label>
          Password
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
        <button type="submit">Sign in</button>
      </Form>
      {error ? <p role="alert">{error}</p> : null}
    </main>
  );
}
