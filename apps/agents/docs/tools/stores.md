# Geo-Radius Stores, Deals & Haul Optimization Tools

## Tool: discover_local_stores

Discover real grocery stores, supermarkets, warehouse clubs, discount grocers, local farm markets, orchards, and butchers within the household's active drawn shopping polygon or `maxTravelMiles` radius ({{travelRadiusMiles}} miles), enriched with current peak seasonal local produce (`getSeasonalProduceForMonth`).

## Tool: report_discovered_store

Report a verified grocery store, supermarket, warehouse club, farmers market, farm stand, orchard, butcher, or international food market discovered during web research. The tool automatically geocodes the address and checks that it falls inside the household's selected map region, then streams it immediately into the user's live discovery picker. Only report real grocery/food shopping destinations — NEVER restaurants, bars, gas stations, or non-food businesses.

## Tool: flag_non_grocery_stores

Flag any businesses from the initial map scan that are NOT real consumer grocery/food stores (such as restaurants, taco shops, cafes, bars, cideries, B2B foodservice distributors, corporate offices, kitchenware/gift shops, strip malls, or trade associations) so they are immediately removed from the store picker with a clear reason.

## Tool: get_store_deals

Retrieve saved weekly circular specials, sale prices, and clippable coupons (`store_deals`) for the household, optionally filtered to a specific `storeId` or active non-expired deals only.

## Tool: save_store_deal

Persist a verified store deal or coupon into `store_deals` with integer cent pricing (`dealPriceCents`, `regularPriceCents`), optional `couponCode`, `dealUrl`, linked `storeId`/`productId`, and `endsAt` expiration timestamp.

## Tool: optimize_haul

Run deterministic multi-store haul optimization (`splitShoppingHaulByApprovedStores`) strictly over the household's **Approved Stores** (`approved: true`). Ranks verified `product_store_listings` by lowest sale/regular price first, then routes seasonal local produce to an approved farmers market, bulk staples to an approved warehouse club, and everyday items to the primary grocer—returning store-grouped subtotals, assignment reasons, direct store deep links, and Walmart SKU metadata for the Companion Browser Extension.
