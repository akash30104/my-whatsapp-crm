# Account protection: audit, design, recovery

Audit date: 25 Dec 2026. Figures come from this app's own database.

## Why the number gets restricted

1. **The connection itself (main cause).** Numbers are linked by QR through
   Baileys, an unofficial WhatsApp Web library (`wa-gateway/`). WhatsApp says
   its products are not for bulk or automated messaging outside the Business
   app and the Business Platform, and that unofficial apps lead to temporary
   and then permanent bans
   ([bulk messaging](https://faq.whatsapp.com/5957850900902049/),
   [temporary bans](https://faq.whatsapp.com/1848531392146538)).
   AI auto-replies on a linked number are automated messaging too.
   No change to this app makes a linked number safe.
2. **Messages to people who had not written first.** Of 291 chats messaged
   (13–25 Dec), the app or team started 129, and 87 people never replied.
3. **No record of permission.** 1,493 contacts, 0 recorded opt-ins. Pasted and
   CSV numbers could be messaged straight away.
4. **Same text to many people, quickly.** Three bulk sends on 13 Dec (76
   messages). In the second, "Number 2" went offline after 42 of 60. A new
   number was linked and sent 25 more minutes later. Moving a campaign to a
   fresh number after the first one drops looks like avoiding enforcement.
5. **No way to unsubscribe**, and nothing stopped campaigns when a number was
   logged out. The gateway also kept reconnecting after WhatsApp refused it.

WhatsApp does not tell this app why it restricted a number, so 2–5 are likely
contributors, not proven ones.

## Bugs found and fixed

- Stop then Resume within the 30 s gap could start two senders on one list.
- A server restart mid-send could message the same person twice.
- The random gap, described as "like a person typing", was a disguise, not
  protection. It is now a plain fixed 30 s.

## What was already there (official Meta side)

Cloud API sending (text, media, templates, buttons), signed webhooks, delivery
status, encrypted tokens, template sync, coexistence sign-up, quality rating
and messaging limit lookup, roles. It is unused: no Meta number is connected.

## Phase 1 (built)

Every campaign path calls `src/lib/protection/protection.ts`:

| Path | Paused | Unsubscribed | No recorded opt-in |
| --- | --- | --- | --- |
| Bulk message (linked number) | stops | skipped | warning before sending |
| Broadcast (Meta) and `/api/v1/broadcasts` | stops | skipped | sent, no warning |
| Reminders | wait (dropped after 24 h) | not sent | sent |
| Chat replies, AI, automations | not affected | not affected | not affected |

- Missing opt-ins were a block at first; on the owner's decision (25 Dec 2026)
  they are a warning, so bulk message keeps working as before. This protects less.
- If the protection check cannot reach the database, nothing is sent.
- Automatic pause: a linked number is logged out or refused, or Meta returns
  368, 131031, 130497 or 131048
  ([error codes](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes)).
- Resuming needs an admin and a written note; each campaign is then resumed by hand.
- Unsubscribe words: `src/lib/protection/opt-out.ts`. The whole message must be
  the request. Only the customer's own START undoes it.
- Tables (migration 076): `contact_consents`, `suppression_list`,
  `messaging_protection`, `compliance_events`, `admin_audit_logs`.

No new environment variables. Apply migration 076 **before** deploying the
code: without its tables, all campaigns refuse to send.

## Next phases

2. Connect the official Meta API; stop bulk on linked numbers.
3. Shared message queue: scheduling, priority, backoff for temporary errors
   only, Meta limits read live, frequency limit per customer.
4. Campaign approval, test send, cost estimate; full health dashboard with
   Meta quality, limits and template status.
5. AI compliance review of campaign text and audience.

## If a number is restricted

1. Press **Emergency stop** on Account protection.
2. Open WhatsApp on that phone and follow what it says. Use "Request a review"
   if it is offered.
3. Unlink the number from this app and use only the official WhatsApp app.
4. Do not move the campaign to another number or link a new one to continue.
5. Wait for the restriction to end, then connect through the official API.
