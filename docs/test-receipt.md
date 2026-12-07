# Fulfillment test receipt

The local tests used Node.js 24, TypeScript, Vitest, real HTTP over loopback and a temporary SQLite database. The order, warehouse and tracking number were synthetic. The Admin GraphQL client was pinned to `2026-10` and pointed at the fixture server.

| Local check | Result |
| --- | --- |
| Partial fulfillment and read-back | One selected line, one shipped unit, one outstanding unit, `LAB-TRACK-001`, notifications off. |
| Completed event replay | Reopened SQLite and returned the original fulfillment ID. The fixture saw one mutation. |
| Wrong event location | Rejected before a mutation. |
| Assignment changed after dispatch | Rejected before a mutation. |
| Quantity exceeded the refreshed outstanding amount | Rejected before a mutation. |
| Fulfillment committed and HTTP response dropped | Held for review across reopening SQLite. Replay and another event could not send a second mutation. |
| Completed event ID reused with different tracking | Rejected. The original fulfillment was preserved. |
| Order was no longer a test order | Rejected before a mutation. |
| Shopify-style mutation user error | Rejected. The fixture state remained unchanged. |

**Local result:** TypeScript check passed. Vitest passed 9 of 9 tests. The CLI completed with one fulfillment mutation and one fulfillment on the final order.

## Shopify dev-store checks

**Deferred.** The Shopify read-back, replay and invalid-event checks have yet to run on a dev store. [Verification checklist](dev-store-verification.md)
