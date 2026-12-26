import { Button, Callout, Flex, TextField } from "@radix-ui/themes";
import { useEffect } from "react";
import { Field, Panel } from "../shell";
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
  // Wakes Aurora while the password is typed, so the first page after signing in is usually warm.
  useEffect(() => void fetch("/warm").catch(() => undefined), []);
  return (
    <Flex className="login" align="center" justify="center" p="4">
      <Panel title="Sign in" className="login-box">
        <p className="logo login-logo" aria-hidden>
          Z3ITWERK
        </p>
        <Form method="post">
          <Field label="Password">
            <TextField.Root type="password" name="password" autoComplete="current-password" required autoFocus />
          </Field>
          {error ? (
            <Callout.Root color="red" role="alert" mt="3">
              <Callout.Text>{error}</Callout.Text>
            </Callout.Root>
          ) : null}
          <Button type="submit" mt="4">
            Sign in
          </Button>
        </Form>
      </Panel>
    </Flex>
  );
}
