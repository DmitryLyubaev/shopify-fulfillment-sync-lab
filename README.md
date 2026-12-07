# Shopify fulfillment sync lab

Take one synthetic order through a simulated warehouse. Ship one of two units, attach a synthetic tracking number, and read the order back to check that one unit remains outstanding.

## Run the local walkthrough

Use Node.js 24 from the repository root.

```sh
npm ci
npm run demo
npm run check
npm test
```

The demo starts a loopback server with local Shopify GraphQL fixtures and creates a fresh SQLite event ledger. It uses the same GraphQL client as the optional dev-store command. The local workflow runs without Shopify credentials. After the first fulfillment, it reopens SQLite, replays the warehouse event and checks that no second fulfillment was created. It also submits a wrong-location event and an event that exceeds the current remaining quantity.

Node.js 24 may print an experimental-feature warning for its built-in SQLite module.

[Captured walkthrough](docs/walkthrough.txt) · [Test receipt](docs/test-receipt.md)

## Field mapping

| Source | Warehouse or Shopify target | Purpose |
| --- | --- | --- |
| `Order.id` | Dispatch and event order ID | Scope the work to the selected test order. |
| `FulfillmentOrder.id` | `lineItemsByFulfillmentOrder[].fulfillmentOrderId` | Select the merchant-managed fulfillment order. |
| `assignedLocation.location.id` | Dispatch and event location ID | Check that the shipment comes from the assigned location before sending a mutation. |
| `FulfillmentOrderLineItem.id` | `fulfillmentOrderLineItems[].id` | Fulfill the exact Shopify fulfillment-order line. |
| `remainingQuantity` | Initial warehouse quantity and pre-write limit | Read the latest outstanding amount before sending the mutation. |
| Shipped quantity | `fulfillmentOrderLineItems[].quantity` | Send one unit explicitly. |
| Synthetic tracking number | `trackingInfo.number` | Verify the same tracking number on read-back. |
| Notifications | `notifyCustomer: false` | Suppress the fulfillment notification. |
| Warehouse event ID | SQLite event ledger, scoped by shop | Return the recorded fulfillment ID on replay. Keep an uncertain write for review. |

The read-back checks the fulfillment ID, shipped quantity, tracking number and line quantity remaining. The lab keeps an event open for review if a write or verification has an uncertain outcome. Read Shopify before deciding how to resolve that event. The CLI does not automatically retry the write.

[Shopify fulfillment guide](https://shopify.dev/docs/apps/build/orders-fulfillment/order-management-apps/build-fulfillment-solutions) · [Fulfillment mutation](https://shopify.dev/docs/api/admin-graphql/latest/mutations/fulfillmentCreate)

## Dev-store verification

The local demo is the default. The separate [dev-store checklist](docs/dev-store-verification.md) documents the credentials, test order and permissions needed for a future verification run.
