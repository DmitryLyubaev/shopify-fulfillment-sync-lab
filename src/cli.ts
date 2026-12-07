import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applyShipment, dispatchOrder, EventStore, simulateShipment } from "./events.js";
import { fixtureIds, startFixture } from "./fixture.js";
import { API_VERSION, graphqlPath, ShopifyClient } from "./shopify.js";

async function walkthrough(client: ShopifyClient, dbFile: string, shopKey: string, orderId: string, locationId: string) {
  const dispatch = await dispatchOrder(client, orderId, locationId);
  console.log(`Warehouse dispatch | units=${dispatch.quantity} | merchant-managed location`);
  const event = simulateShipment(dispatch);
  console.log(`Warehouse shipment | units=${event.quantity} | tracking=${event.trackingNumber}`);

  const firstStore = new EventStore(dbFile);
  let result;
  try {
    result = await applyShipment(client, firstStore, shopKey, dispatch, event);
  } finally {
    firstStore.close();
  }
  if (result.status !== "fulfilled") {
    const detail = "reason" in result ? result.reason : "The event already has a fulfillment.";
    throw new Error(`Fulfillment did not pass verification. ${detail}`);
  }
  console.log(`Verified partial fulfillment | shipped=1 | outstanding=${result.remainingQuantity} | notifications=off`);

  const reopenedStore = new EventStore(dbFile);
  try {
    const replay = await applyShipment(client, reopenedStore, shopKey, dispatch, event);
    if (replay.status !== "replay" || replay.fulfillmentId !== result.fulfillmentId) {
      throw new Error("Replay did not resolve to the original fulfillment.");
    }
    console.log("Replay after reopening SQLite | original fulfillment returned");
    const wrongLocation = await applyShipment(client, reopenedStore, shopKey, dispatch, {
      ...event, eventId: `${event.eventId}/wrong-location`, locationId: "gid://shopify/Location/0",
    });
    const excess = await applyShipment(client, reopenedStore, shopKey, dispatch, {
      ...event, eventId: `${event.eventId}/excess`, quantity: 2,
    });
    if (wrongLocation.status !== "rejected" || !wrongLocation.reason.includes("location") ||
        excess.status !== "rejected" || !excess.reason.includes("outstanding")) {
      throw new Error("An invalid shipment did not produce the expected rejection.");
    }
    console.log("Wrong location | rejected");
    console.log("Above outstanding quantity | rejected");
  } finally {
    reopenedStore.close();
  }

  const final = await client.readOrder(orderId);
  const actual = final.fulfillments[0];
  const remaining = final.fulfillmentOrders.find(item => item.id === dispatch.fulfillmentOrderId)
    ?.lines.find(line => line.id === dispatch.lineId)?.remainingQuantity;
  if (final.displayFulfillmentStatus !== "PARTIALLY_FULFILLED" ||
      final.fulfillments.length !== 1 || actual?.id !== result.fulfillmentId ||
      actual.totalQuantity !== 1 || remaining !== 1 || !actual.trackingInfo.some(item => item.number === event.trackingNumber)) {
    throw new Error("The final order did not have exactly one verified fulfillment.");
  }
  console.log(`Final read-back | shipped=1 | outstanding=1 | tracking=${event.trackingNumber} | fulfillments=1`);
}

async function demo() {
  const directory = await mkdtemp(join(tmpdir(), "fulfillment-demo-"));
  try {
    const fixture = await startFixture();
    try {
      console.log(`Local GraphQL fixtures | Admin API ${API_VERSION} | simulated warehouse`);
      const client = new ShopifyClient(fixture.endpoint, "fixture-token");
      await walkthrough(client, join(directory, "events.sqlite"), "fixture-shop", fixtureIds.order, fixtureIds.location);
      if (fixture.writes.length !== 1) throw new Error("Expected exactly one outgoing fulfillment mutation.");
      console.log("Local transport | fulfillment mutations=1");
    } finally {
      await fixture.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function required(name: string, pattern?: RegExp): string {
  const value = process.env[name]?.trim();
  if (!value || (pattern && !pattern.test(value))) throw new Error(`Set a valid ${name} for the dev-store run.`);
  return value;
}

async function devStore() {
  const shop = required("SHOPIFY_DEV_SHOP", /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/);
  const order = required("SHOPIFY_TEST_ORDER_ID", /^gid:\/\/shopify\/Order\/[1-9]\d*$/);
  const location = required("SHOPIFY_TEST_LOCATION_ID", /^gid:\/\/shopify\/Location\/[1-9]\d*$/);
  const token = required("SHOPIFY_ADMIN_ACCESS_TOKEN");
  const client = new ShopifyClient(new URL(`https://${shop}${graphqlPath}`), token);
  console.log(`Shopify dev-store verification | Admin API ${API_VERSION} | simulated warehouse`);
  await walkthrough(client, resolve("dev-store.sqlite"), shop, order, location);
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "demo") {
    await demo();
  } else if (args.length === 2 && args[0] === "dev-store" && args[1] === "--confirm-dev-write") {
    await devStore();
  } else {
    console.error("Use npm run demo or npm run dev-store -- --confirm-dev-write.");
    process.exitCode = 2;
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "Unexpected failure.";
  console.error(`Walkthrough stopped. ${message}`);
  process.exitCode = 1;
}
