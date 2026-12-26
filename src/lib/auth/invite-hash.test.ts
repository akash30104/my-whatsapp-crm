import { expect, it } from "vitest";
import { generateInviteToken } from "./invitations";
import { inviteHashForSignup } from "./invite-hash";

it("matches the hash stored for the invitation", async () => {
  const { token, hash } = generateInviteToken();
  expect(await inviteHashForSignup(token)).toBe(hash);
});
