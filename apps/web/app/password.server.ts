import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const scryptOptions = { N: 16384, r: 8, p: 1 } as const;

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived as Buffer);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 32, scryptOptions);
  return `scrypt$${scryptOptions.N}$${scryptOptions.r}$${scryptOptions.p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, cost, blockSize, parallel, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !cost || !blockSize || !parallel || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const hash = await scryptAsync(password, Buffer.from(saltHex, "hex"), expected.length, {
    N: Number(cost),
    r: Number(blockSize),
    p: Number(parallel),
  });
  if (hash.length !== expected.length) return false;
  return timingSafeEqual(hash, expected);
}
