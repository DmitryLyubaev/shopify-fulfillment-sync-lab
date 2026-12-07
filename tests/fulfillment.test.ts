import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyShipment, dispatchOrder, EventStore, simulateShipment } from "../src/events.js";
import { fixtureIds, startFixture, type FixtureServer } from "../src/fixture.js";
import { ShopifyClient } from "../src/shopify.js";

describe("fulfillment workflow over local GraphQL and SQLite", () => {
  const shopKey = "fixture-shop";
  let fixture: FixtureServer;
  let directory: string;
  let database: string;
  let store: EventStore;
  let client: ShopifyClient;

  beforeEach(async () => {
    fixture = await startFixture();
    directory = await mkdtemp(join(tmpdir(), "fulfillment-test-"));
    database = join(directory, "events.sqlite");
    client = new ShopifyClient(fixture.endpoint, "fixture-token");
    store = new EventStore(database);
  });

  afterEach(async () => {
    store?.close();
    await fixture?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  const dispatchTestOrder = () => dispatchOrder(client, fixtureIds.order, fixtureIds.location);

  it("writes exactly one explicitly selected unit with tracking and customer notifications off", async () => {
    const dispatch = await dispatchTestOrder();
    expect(dispatch).toStrictEqual({
      orderId: fixtureIds.order, fulfillmentOrderId: fixtureIds.fulfillmentOrder,
      locationId: fixtureIds.location, lineId: fixtureIds.line, quantity: 2,
    });
    const result = await applyShipment(client, store, shopKey, dispatch, simulateShipment(dispatch));

    expect(result).toEqual({ status: "fulfilled", fulfillmentId: fixtureIds.fulfillment, remainingQuantity: 1 });
    expect(fixture.writes).toEqual([{
      lineItemsByFulfillmentOrder: [{
        fulfillmentOrderId: fixtureIds.fulfillmentOrder,
        fulfillmentOrderLineItems: [{ id: fixtureIds.line, quantity: 1 }],
      }],
      trackingInfo: { number: "LAB-TRACK-001" },
      notifyCustomer: false,
    }]);
    const order = await client.readOrder(fixtureIds.order);
    expect(order.displayFulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    expect(order.fulfillmentOrders[0]?.lines[0]?.remainingQuantity).toBe(1);
    expect(order.fulfillments).toEqual([{
      id: fixtureIds.fulfillment, totalQuantity: 1, status: "SUCCESS", trackingInfo: [{ number: "LAB-TRACK-001" }],
    }]);
  });

  it("replays the completed result after reopening the SQLite database without another mutation", async () => {
    const dispatch = await dispatchTestOrder();
    const event = simulateShipment(dispatch);
    await applyShipment(client, store, shopKey, dispatch, event);
    store.close();
    store = new EventStore(database);

    expect(await applyShipment(client, store, shopKey, dispatch, event))
      .toEqual({ status: "replay", fulfillmentId: fixtureIds.fulfillment });
    expect(fixture.writes).toHaveLength(1);
  });

  it("rejects an event for another location before attempting a mutation", async () => {
    const dispatch = await dispatchTestOrder();
    const event = { ...simulateShipment(dispatch), locationId: "gid://shopify/Location/9999" };
    expect(await applyShipment(client, store, shopKey, dispatch, event))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/location/i) });
    expect(fixture.writes).toHaveLength(0);
  });

  it("rejects a stale dispatch after Shopify changes the assigned location", async () => {
    const dispatch = await dispatchTestOrder();
    fixture.moveOrder("gid://shopify/Location/9999");
    expect(await applyShipment(client, store, shopKey, dispatch, simulateShipment(dispatch)))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/location/i) });
    expect(fixture.writes).toHaveLength(0);
  });

  it("rejects a quantity above the current outstanding amount", async () => {
    const dispatch = await dispatchTestOrder();
    fixture.setRemaining(1);
    const event = { ...simulateShipment(dispatch), quantity: 2 };
    expect(await applyShipment(client, store, shopKey, dispatch, event))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/outstanding/i) });
    expect(fixture.writes).toHaveLength(0);
  });

  it("holds an uncertain mutation for review and never resends it after a restart", async () => {
    const dispatch = await dispatchTestOrder();
    const event = simulateShipment(dispatch);
    fixture.dropNextWriteResponse();

    expect(await applyShipment(client, store, shopKey, dispatch, event)).toMatchObject({ status: "needs-review" });
    store.close();
    store = new EventStore(database);
    expect(await applyShipment(client, store, shopKey, dispatch, event)).toMatchObject({ status: "needs-review" });
    expect(await applyShipment(client, store, shopKey, dispatch, { ...event, eventId: "SECOND" }))
      .toMatchObject({ status: "needs-review" });
    expect(fixture.writes).toHaveLength(1);
    expect((await client.readOrder(fixtureIds.order)).fulfillments).toHaveLength(1);
  });

  it("rejects reuse of a completed event ID with changed tracking", async () => {
    const dispatch = await dispatchTestOrder();
    const event = simulateShipment(dispatch);
    await applyShipment(client, store, shopKey, dispatch, event);
    expect(await applyShipment(client, store, shopKey, dispatch, { ...event, trackingNumber: "LAB-OTHER" }))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/changed/i) });
    expect(fixture.writes).toHaveLength(1);
  });

  it("rejects an order that is no longer marked as a test order", async () => {
    const dispatch = await dispatchTestOrder();
    fixture.setTestOrder(false);
    expect(await applyShipment(client, store, shopKey, dispatch, simulateShipment(dispatch)))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/test order/i) });
    expect(fixture.writes).toHaveLength(0);
  });

  it("rejects a definitive Shopify user error and leaves the order unchanged", async () => {
    const dispatch = await dispatchTestOrder();
    fixture.refuseNextWrite();
    expect(await applyShipment(client, store, shopKey, dispatch, simulateShipment(dispatch)))
      .toMatchObject({ status: "rejected", reason: expect.stringMatching(/Shopify rejected/i) });
    expect(fixture.writes).toHaveLength(1);
    expect((await client.readOrder(fixtureIds.order)).fulfillments).toHaveLength(0);
  });
});
