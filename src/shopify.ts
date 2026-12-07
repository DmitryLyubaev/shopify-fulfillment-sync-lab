import type { Fulfillment, FulfillmentInput, FulfillmentOrderLine, OrderSnapshot } from "./contracts.js";

export const API_VERSION = "2026-10";
export const graphqlPath = `/admin/api/${API_VERSION}/graphql.json`;

const orderQuery = `
  query ReadTestOrder($orderId: ID!) {
    shop { plan { partnerDevelopment } }
    order(id: $orderId) {
      id
      test
      displayFulfillmentStatus
      fulfillmentOrders(first: 10) {
        pageInfo { hasNextPage }
        nodes {
          id
          assignedLocation { location { id } }
          supportedActions { action }
          lineItems(first: 10) {
            pageInfo { hasNextPage }
            nodes { id totalQuantity remainingQuantity }
          }
        }
      }
      fulfillments {
        id
        status
        totalQuantity
        trackingInfo(first: 5) { number }
      }
    }
  }
`;

const createMutation = `
  mutation CreatePartialFulfillment($fulfillment: FulfillmentInput!) {
    fulfillmentCreate(fulfillment: $fulfillment) {
      fulfillment { id }
      userErrors { field message }
    }
  }
`;

interface Connection<T> {
  pageInfo: { hasNextPage: boolean };
  nodes: T[];
}

interface OrderResponse {
  shop: { plan: { partnerDevelopment: boolean } };
  order: {
    id: string;
    test: boolean;
    displayFulfillmentStatus: string;
    fulfillments: Fulfillment[];
    fulfillmentOrders: Connection<{
      id: string;
      assignedLocation: { location: { id: string } | null };
      supportedActions: { action: string }[];
      lineItems: Connection<FulfillmentOrderLine>;
    }>;
  } | null;
}

export class FulfillmentRejected extends Error {
  constructor() {
    super("Shopify rejected the fulfillment.");
  }
}

export class ShopifyClient {
  constructor(private readonly endpoint: URL, private readonly token: string) {}

  async readOrder(id: string): Promise<OrderSnapshot> {
    const { shop, order } = await this.request<OrderResponse>("ReadTestOrder", orderQuery, { orderId: id });
    if (!order || order.id !== id) throw new Error("Shopify did not return the selected order.");
    if (order.fulfillmentOrders.pageInfo.hasNextPage ||
        order.fulfillmentOrders.nodes.some(group => group.lineItems.pageInfo.hasNextPage)) {
      throw new Error("The selected order exceeds the demo's fixture size.");
    }
    return {
      id: order.id,
      test: order.test,
      partnerDevelopment: shop.plan.partnerDevelopment,
      displayFulfillmentStatus: order.displayFulfillmentStatus,
      fulfillments: order.fulfillments,
      fulfillmentOrders: order.fulfillmentOrders.nodes.map(group => ({
        id: group.id,
        locationId: group.assignedLocation.location?.id ?? null,
        canCreate: group.supportedActions.some(({ action }) => action === "CREATE_FULFILLMENT"),
        lines: group.lineItems.nodes,
      })),
    };
  }

  async createFulfillment(input: FulfillmentInput): Promise<string> {
    const { fulfillmentCreate: result } = await this.request<{
      fulfillmentCreate: { fulfillment: { id: string } | null; userErrors: unknown[] };
    }>("CreatePartialFulfillment", createMutation, { fulfillment: input });
    if (result.userErrors.length && !result.fulfillment) throw new FulfillmentRejected();
    if (result.userErrors.length || !result.fulfillment?.id) {
      throw new Error("Shopify did not confirm a fulfillment ID.");
    }
    return result.fulfillment.id;
  }

  private async request<T>(operationName: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/json", "x-shopify-access-token": this.token },
      body: JSON.stringify({ operationName, query, variables }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Shopify Admin GraphQL returned HTTP ${response.status}.`);
    }
    const result = await response.json() as { data?: T; errors?: unknown[] };
    if (result.errors?.length || !result.data) {
      throw new Error("Shopify Admin GraphQL returned errors or no data.");
    }
    return result.data;
  }
}
