import { describe, expect, it } from "vitest";
import { removeSecrets } from "./remove-secrets";

/** Made-up keys, put together here so that no scanner takes this file for a leak. */
const made = (...parts: string[]) => parts.join("");

describe("removing passwords and keys", () => {
  it.each([
    [
      "a connection address",
      "mongodb+srv://bob:hunter2/x@db.example.com/office",
      "mongodb+srv://bob:[removed]@db.example.com/office",
    ],
    [
      "a named password",
      'set DB_PASSWORD="hunter2" first',
      'set DB_PASSWORD="[removed]" first',
    ],
    [
      "a named key in JSON",
      '{"apiKey": "abc123", "port": 1}',
      '{"apiKey": "[removed]", "port": 1}',
    ],
    [
      "a bearer header",
      "Authorization: Bearer abc.def",
      "Authorization: Bearer [removed]",
    ],
    [
      "a JWT",
      made("got eyJ", "hbGciOi.eyJzdWIi.c2ln", " back"),
      "got [removed] back",
    ],
    [
      "a key with its maker's mark",
      made(
        "use sk",
        "-ant-api03-abcdefghijklmnop",
        " and gh",
        "p_abcdefghijklmnopqrst",
        ".",
      ),
      "use [removed] and [removed].",
    ],
    [
      "a private key",
      made(
        "-----BEGIN RSA PRIVATE",
        " KEY-----\nabc\n-----END RSA PRIVATE",
        " KEY-----",
      ),
      "[removed]",
    ],
  ])("takes out %s and leaves the rest", (_name, text, cleaned) => {
    expect(removeSecrets({ list: [{ text }] })).toEqual({
      list: [{ text: cleaned }],
    });
  });

  it("leaves ordinary words about passwords and tokens alone", () => {
    const text =
      "The leader's token count is 400k tokens; the password stays on the Mac.";
    expect(removeSecrets(text)).toBe(text);
  });
});
