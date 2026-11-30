import { describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { sha256hex, solveChallenge } from "../src/overlay/captcha";

// A verifier written the way Billet's `verifyCaptcha` is: base64 JSON, an
// HMAC over salt:challenge:expires, and sha256(salt + number) === challenge.
const SECRET = "test-secret";
const sign = (salt: string, challenge: string, expires: number) =>
  createHmac("sha256", SECRET)
    .update(`${salt}:${challenge}:${expires}`)
    .digest("hex");

const issue = (answer: number, maxnumber = 2000) => {
  const salt = "abc123";
  const challenge = createHash("sha256")
    .update(`${salt}${answer}`)
    .digest("hex");
  const expires = Date.now() + 60_000;
  return {
    salt,
    challenge,
    expires,
    maxnumber,
    signature: sign(salt, challenge, expires),
  };
};

const verify = (payload: string): boolean => {
  const s = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  return (
    s.signature === sign(s.salt, s.challenge, s.expires) &&
    createHash("sha256").update(`${s.salt}${s.number}`).digest("hex") ===
      s.challenge
  );
};

describe("overlay captcha", () => {
  test("the hash matches node's sha256", () => {
    for (const input of ["", "abc", "a".repeat(200), "héllo"]) {
      expect(sha256hex(input)).toBe(
        createHash("sha256").update(input).digest("hex"),
      );
    }
  });

  test("a solved payload passes a Billet-style verifier", async () => {
    const payload = await solveChallenge(issue(1234));
    expect(payload).not.toBeNull();
    expect(verify(payload as string)).toBe(true);
  });

  test("gives up on an unsolvable challenge", async () => {
    const c = { ...issue(5000, 10) };
    expect(await solveChallenge(c)).toBeNull();
  });
});
