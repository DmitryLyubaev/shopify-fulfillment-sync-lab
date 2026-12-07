import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Fulfillment, FulfillmentInput } from "./contracts.js";
import { graphqlPath } from "./shopify.js";

export const fixtureIds = {
  order: "gid://shopify/Order/1001",
  fulfillmentOrder: "gid://shopify/FulfillmentOrder/2001",
  location: "gid://shopify/Location/3001",
  line: "gid://shopify/FulfillmentOrderLineItem/4001",
  fulfillment: "gid://shopify/Fulfillment/5001",
};

export interface FixtureServer {
  endpoint: URL;
  writes: FulfillmentInput[];
  dropNextWriteResponse(): void;
  refuseNextWrite(): void;
  setTestOrder(test: boolean): void;
  moveOrder(locationId: string): void;
  setRemaining(quantity: number): void;
  close(): Promise<void>;
}

export async function startFixture(): Promise<FixtureServer> {
  const writes: FulfillmentInput[] = [];
  const fulfillments: Fulfillment[] = [];
  let remaining = 2;
  let location = fixtureIds.location;
  let test = true;
  let drop = false;
  let refuse = false;

  async function receive(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST" || req.url !== graphqlPath ||
        req.headers["x-shopify-access-token"] !== "fixture-token") {
      res.writeHead(400).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      operationName: string;
      variables: { orderId?: string; fulfillment?: FulfillmentInput };
    };

    if (input.operationName === "ReadTestOrder") {
      send(res, {
        data: {
          shop: { plan: { partnerDevelopment: true } },
          order: input.variables.orderId === fixtureIds.order ? {
            id: fixtureIds.order,
            test,
            displayFulfillmentStatus: fulfillments.length ? "PARTIALLY_FULFILLED" : "UNFULFILLED",
            fulfillmentOrders: connection([{
              id: fixtureIds.fulfillmentOrder,
              assignedLocation: { location: { id: location } },
              supportedActions: [{ action: "CREATE_FULFILLMENT" }],
              lineItems: connection([{ id: fixtureIds.line, totalQuantity: 2, remainingQuantity: remaining }]),
            }]),
            fulfillments,
          } : null,
        },
      });
      return;
    }

    const fulfillment = input.variables.fulfillment;
    if (input.operationName !== "CreatePartialFulfillment" || !fulfillment) {
      res.writeHead(400).end();
      return;
    }
    writes.push(fulfillment);
    const groups = fulfillment.lineItemsByFulfillmentOrder;
    const group = groups[0];
    const line = group?.fulfillmentOrderLineItems[0];
    if (refuse || groups.length !== 1 || group?.fulfillmentOrderId !== fixtureIds.fulfillmentOrder ||
        group.fulfillmentOrderLineItems.length !== 1 || line?.id !== fixtureIds.line ||
        !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > remaining ||
        fulfillment.notifyCustomer !== false || !fulfillment.trackingInfo?.number) {
      refuse = false;
      send(res, { data: { fulfillmentCreate: {
        fulfillment: null, userErrors: [{ field: ["fulfillment"], message: "Fixture rejected the shipment" }],
      } } });
      return;
    }
    remaining -= line.quantity;
    const id = `gid://shopify/Fulfillment/${5001 + fulfillments.length}`;
    fulfillments.push({
      id, totalQuantity: line.quantity, status: "SUCCESS",
      trackingInfo: [{ number: fulfillment.trackingInfo.number }],
    });
    const result = { data: { fulfillmentCreate: { fulfillment: { id }, userErrors: [] } } };
    if (drop) {
      drop = false;
      const body = JSON.stringify(result);
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.write(body.slice(0, 1), () => res.destroy());
      return;
    }
    send(res, result);
  }

  const server = createServer((req, res) => {
    void receive(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture server did not start.");
  return {
    endpoint: new URL(`http://127.0.0.1:${address.port}${graphqlPath}`),
    writes,
    dropNextWriteResponse: () => { drop = true; },
    refuseNextWrite: () => { refuse = true; },
    moveOrder: locationId => { location = locationId; },
    setRemaining: quantity => { remaining = quantity; },
    setTestOrder: value => { test = value; },
    close: () => new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())),
  };
}

function connection<T>(nodes: T[]) {
  return { nodes, pageInfo: { hasNextPage: false } };
}

function send(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}
