export interface FulfillmentOrderLine {
  id: string;
  totalQuantity: number;
  remainingQuantity: number;
}

export interface FulfillmentOrder {
  id: string;
  locationId: string | null;
  canCreate: boolean;
  lines: FulfillmentOrderLine[];
}

export interface Fulfillment {
  id: string;
  status: string;
  totalQuantity: number;
  trackingInfo: { number: string }[];
}

export interface OrderSnapshot {
  id: string;
  test: boolean;
  partnerDevelopment: boolean;
  displayFulfillmentStatus: string;
  fulfillmentOrders: FulfillmentOrder[];
  fulfillments: Fulfillment[];
}

export interface Dispatch {
  orderId: string;
  fulfillmentOrderId: string;
  locationId: string;
  lineId: string;
  quantity: number;
}

export interface ShipmentEvent extends Omit<Dispatch, "quantity"> {
  eventId: string;
  quantity: number;
  trackingNumber: string;
}

export interface FulfillmentInput {
  lineItemsByFulfillmentOrder: {
    fulfillmentOrderId: string;
    fulfillmentOrderLineItems: { id: string; quantity: number }[];
  }[];
  trackingInfo: { number: string };
  notifyCustomer: false;
}

export type EventResult =
  | { status: "fulfilled"; fulfillmentId: string; remainingQuantity: number }
  | { status: "replay"; fulfillmentId: string }
  | { status: "rejected" | "needs-review"; reason: string };
