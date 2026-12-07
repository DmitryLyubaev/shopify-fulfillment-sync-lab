import { DatabaseSync } from "node:sqlite";
import type { Dispatch, EventResult, OrderSnapshot, ShipmentEvent } from "./contracts.js";
import { FulfillmentRejected, type ShopifyClient } from "./shopify.js";

interface StoredEvent {
  payload: string;
  state: "pending" | "done" | "rejected" | "review";
  fulfillmentId: string | null;
  reason: string | null;
}

export class EventStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS shipment_event (
        shop TEXT NOT NULL,
        event_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'rejected', 'review')),
        fulfillment_id TEXT,
        reason TEXT,
        PRIMARY KEY (shop, event_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS shipment_order_in_progress
        ON shipment_event (shop, order_id) WHERE state IN ('pending', 'review');
    `);
  }

  claim(shop: string, event: ShipmentEvent, payload: string): "claimed" | StoredEvent | "order-blocked" {
    const result = this.db.prepare(`
      INSERT INTO shipment_event (shop, event_id, order_id, payload, state)
      VALUES (?, ?, ?, ?, 'pending') ON CONFLICT DO NOTHING
    `).run(shop, event.eventId, event.orderId, payload);
    if (result.changes === 1) return "claimed";
    const row = this.db.prepare(`
      SELECT payload, state, fulfillment_id AS fulfillmentId, reason
      FROM shipment_event WHERE shop = ? AND event_id = ?
    `).get(shop, event.eventId) as StoredEvent | undefined;
    return row ?? "order-blocked";
  }

  finish(shop: string, eventId: string, state: Exclude<StoredEvent["state"], "pending">,
    fulfillmentId: string | null, reason: string | null): void {
    this.db.prepare(`
      UPDATE shipment_event SET state = ?, fulfillment_id = ?, reason = ?
      WHERE shop = ? AND event_id = ? AND state = 'pending'
    `).run(state, fulfillmentId, reason, shop, eventId);
  }

  close(): void {
    this.db.close();
  }
}

class InvalidShipment extends Error {}

function requireTestOrder(order: OrderSnapshot): void {
  if (order.partnerDevelopment !== true || order.test !== true) {
    throw new InvalidShipment("A test order on a Shopify dev store is required.");
  }
}

export async function dispatchOrder(client: ShopifyClient, orderId: string, locationId: string): Promise<Dispatch> {
  const order = await client.readOrder(orderId);
  requireTestOrder(order);
  const [group] = order.fulfillmentOrders;
  if (order.fulfillmentOrders.length !== 1 || !group || group.locationId !== locationId || !group.canCreate) {
    throw new InvalidShipment("Expected one fulfillable order group at the selected merchant location.");
  }
  const [line] = group.lines;
  if (group.lines.length !== 1 || !line || line.totalQuantity !== 2 || line.remainingQuantity !== 2 || order.fulfillments.length) {
    throw new InvalidShipment("Expected a fresh test order with one line and two units outstanding.");
  }
  return { orderId, fulfillmentOrderId: group.id, locationId, lineId: line.id, quantity: line.remainingQuantity };
}

export function simulateShipment(dispatch: Dispatch): ShipmentEvent {
  return { ...dispatch, eventId: `lab-shipment/${dispatch.fulfillmentOrderId}`, quantity: 1, trackingNumber: "LAB-TRACK-001" };
}

export async function applyShipment(
  client: ShopifyClient, store: EventStore, shopKey: string, dispatch: Dispatch, event: ShipmentEvent,
): Promise<EventResult> {
  if (event.locationId !== dispatch.locationId) {
    return { status: "rejected", reason: "The event location does not match the dispatched location." };
  }
  if (event.orderId !== dispatch.orderId || event.fulfillmentOrderId !== dispatch.fulfillmentOrderId ||
      event.lineId !== dispatch.lineId || !event.eventId.trim() || !event.trackingNumber.trim() ||
      !Number.isSafeInteger(event.quantity) || event.quantity < 1) {
    return { status: "rejected", reason: "The event has an invalid dispatch reference, quantity, or tracking value." };
  }

  const payload = JSON.stringify([
    event.orderId, event.fulfillmentOrderId, event.locationId, event.lineId, event.quantity, event.trackingNumber,
  ]);
  const claim = store.claim(shopKey, event, payload);
  if (claim === "order-blocked") {
    return { status: "needs-review", reason: "An earlier shipment on this order is pending or needs review." };
  }
  if (claim !== "claimed") {
    if (claim.payload !== payload) return { status: "rejected", reason: "The event payload changed for this event ID." };
    if (claim.state === "done" && claim.fulfillmentId) return { status: "replay", fulfillmentId: claim.fulfillmentId };
    if (claim.state === "rejected") return { status: "rejected", reason: claim.reason ?? "Event was rejected." };
    return { status: "needs-review", reason: claim.reason ?? "Verify the pending shipment before any further writes." };
  }

  let fulfillmentId: string | null = null;
  try {
    const before = await client.readOrder(event.orderId);
    requireTestOrder(before);
    const group = before.fulfillmentOrders.find(item => item.id === event.fulfillmentOrderId);
    if (!group || group.locationId !== event.locationId) {
      throw new InvalidShipment("The assigned Shopify location changed.");
    }
    if (!group.canCreate) throw new InvalidShipment("Shopify no longer allows fulfillment for this order.");
    const line = group.lines.find(item => item.id === event.lineId);
    if (!line || event.quantity > line.remainingQuantity || event.quantity > dispatch.quantity) {
      throw new InvalidShipment("The shipment quantity exceeds the outstanding dispatched quantity.");
    }

    fulfillmentId = await client.createFulfillment({
      lineItemsByFulfillmentOrder: [{
        fulfillmentOrderId: event.fulfillmentOrderId,
        fulfillmentOrderLineItems: [{ id: event.lineId, quantity: event.quantity }],
      }],
      trackingInfo: { number: event.trackingNumber },
      notifyCustomer: false,
    });
    const after = await client.readOrder(event.orderId);
    const remaining = after.fulfillmentOrders.find(item => item.id === group.id)
      ?.lines.find(item => item.id === line.id)?.remainingQuantity;
    const fulfillment = after.fulfillments.find(item => item.id === fulfillmentId);
    if (remaining === undefined || remaining !== line.remainingQuantity - event.quantity ||
        fulfillment?.status !== "SUCCESS" || fulfillment.totalQuantity !== event.quantity ||
        !fulfillment.trackingInfo.some(item => item.number === event.trackingNumber)) {
      throw new Error("Fulfillment read-back did not match the shipment.");
    }
    store.finish(shopKey, event.eventId, "done", fulfillmentId, null);
    return { status: "fulfilled", fulfillmentId, remainingQuantity: remaining };
  } catch (error) {
    if (error instanceof InvalidShipment || error instanceof FulfillmentRejected) {
      store.finish(shopKey, event.eventId, "rejected", null, error.message);
      return { status: "rejected", reason: error.message };
    }
    const reason = "Confirm the Shopify outcome before attempting another fulfillment.";
    store.finish(shopKey, event.eventId, "review", fulfillmentId, reason);
    return { status: "needs-review", reason };
  }
}
