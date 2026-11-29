import { hashPassword } from "../app/password.server.ts";

const password = process.argv[2];
if (!password) {
  console.error("Usage: pnpm --filter @z3itwerk/web hash-password <password>");
  process.exit(1);
}

console.log(await hashPassword(password));
