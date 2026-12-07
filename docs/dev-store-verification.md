# Shopify dev-store verification

**Status:** Deferred. The local receipt applies to the fixture server.

1. Use an authorised personal Shopify dev store and install a test app scoped to that store. Grant `read_orders`, `read_locations`, and `write_merchant_managed_fulfillment_orders`. The write scope includes the matching fulfillment-order read access. Shopify also requires the `fulfill_and_ship_orders` user permission. [Dev stores](https://shopify.dev/docs/apps/build/stores/development-stores) · [Manage scopes](https://shopify.dev/docs/apps/build/authentication-authorization/manage-access-scopes) · [Mutation permissions](https://shopify.dev/docs/api/admin-graphql/latest/mutations/fulfillmentCreate)
2. Create a test order using a Shopify test payment flow, with two units of one synthetic product assigned to one merchant-managed location. Keep all real contact information out of the order.
3. Set these values in the local shell. Use the actual store and resource IDs locally and keep them out of the receipt. Supply the Admin API access token through a local environment variable.

| Variable | Value |
| --- | --- |
| `SHOPIFY_DEV_SHOP` | The authorised dev-store hostname ending in `.myshopify.com`. |
| `SHOPIFY_ADMIN_ACCESS_TOKEN` | An access token for the installed test app. |
| `SHOPIFY_TEST_ORDER_ID` | The test order's GraphQL ID. |
| `SHOPIFY_TEST_LOCATION_ID` | The merchant-managed location's GraphQL ID. |

4. From the repo root, run `npm run dev-store -- --confirm-dev-write`. The command checks the dev-store and test-order flags before writing. Keep the local `dev-store.sqlite` ledger for this store and order while reviewing the result.
5. Read back one shipped unit, one outstanding unit and `LAB-TRACK-001`. The CLI also checks replay and both invalid events. Confirm the final fulfillment count is one. Record the date, API version, outcomes and quantities in the test receipt. Use a redacted receipt if it is shared.

The adapter pins Shopify Admin GraphQL `2026-10`. Review the selected API version and test app installation before a future run. [Order reference](https://shopify.dev/docs/api/admin-graphql/latest/objects/Order) · [Dev-store flag](https://shopify.dev/docs/api/admin-graphql/latest/objects/ShopPlan)
