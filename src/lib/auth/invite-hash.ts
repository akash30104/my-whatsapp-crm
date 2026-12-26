/**
 * Browser version of `hashInviteToken` (SHA-256 hex). Sign-up sends
 * this instead of the token, so the token never ends up in the user's
 * stored metadata. Checked by migration 079.
 */
export async function inviteHashForSignup(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
