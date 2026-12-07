/**
 * Entity kind registry. `scope: 'outlet'` kinds must carry an outlet id and are filtered by the actor's outlet
 * scope; `scope: 'tenant'` kinds are shared across a tenant's outlets. Only `indexed` JSON fields may be used in
 * repository filters, which also keeps filter keys out of SQL text.
 */
/** @type {Record<string, { scope: 'tenant' | 'outlet', indexed: string[] }>} */
export const KINDS = {
  // organisation and access
  brand: { scope: 'tenant', indexed: [] },
  outlet: { scope: 'tenant', indexed: ['status', 'brandId', 'code'] },
  staff: { scope: 'tenant', indexed: ['userId', 'role', 'status', 'email'] },
  session: { scope: 'tenant', indexed: ['userId', 'deviceId', 'status'] },
  device: { scope: 'tenant', indexed: ['userId', 'status'] },
  api_key: { scope: 'tenant', indexed: ['prefix', 'status'] },
  webhook_endpoint: { scope: 'tenant', indexed: ['status'] },
  settings: { scope: 'tenant', indexed: [] },
  // catalogue
  menu_category: { scope: 'tenant', indexed: ['brandId'] },
  menu_item: { scope: 'tenant', indexed: ['categoryId', 'brandId', 'status', 'sku'] },
  outlet_override: { scope: 'outlet', indexed: ['itemId'] },
  // operations
  table: { scope: 'outlet', indexed: ['status', 'code', 'area'] },
  table_session: { scope: 'outlet', indexed: ['status', 'tableId'] },
  order: {
    scope: 'outlet',
    indexed: ['status', 'channel', 'tableSessionId', 'customerId', 'businessDate', 'clientId'],
  },
  kot: { scope: 'outlet', indexed: ['status', 'orderId', 'station'] },
  shift: { scope: 'outlet', indexed: ['status', 'cashierId', 'businessDate'] },
  approval: { scope: 'outlet', indexed: ['status', 'type', 'orderId'] },
  print_job: { scope: 'outlet', indexed: ['status', 'printer'] },
  sync_conflict: { scope: 'outlet', indexed: ['status', 'clientId'] },
  // payments and tax
  payment: { scope: 'outlet', indexed: ['status', 'orderId', 'method', 'provider', 'providerRef', 'businessDate'] },
  refund: { scope: 'outlet', indexed: ['status', 'paymentId', 'orderId', 'businessDate'] },
  settlement: { scope: 'outlet', indexed: ['status', 'provider', 'settlementRef'] },
  invoice: { scope: 'outlet', indexed: ['orderId', 'number', 'businessDate', 'status'] },
  credit_note: { scope: 'outlet', indexed: ['invoiceId', 'number', 'businessDate'] },
  webhook_event: { scope: 'tenant', indexed: ['provider', 'eventId', 'status'] },
  // inventory
  ingredient: { scope: 'tenant', indexed: ['name', 'status'] },
  recipe: { scope: 'tenant', indexed: ['itemId', 'status', 'ingredientId'] },
  supplier: { scope: 'tenant', indexed: ['status', 'name'] },
  requisition: { scope: 'outlet', indexed: ['status'] },
  purchase_order: { scope: 'outlet', indexed: ['status', 'supplierId'] },
  goods_receipt: { scope: 'outlet', indexed: ['poId', 'status'] },
  purchase_invoice: { scope: 'outlet', indexed: ['poId', 'supplierId', 'status'] },
  stock_config: { scope: 'outlet', indexed: ['ingredientId'] },
  // customers and engagement
  customer: { scope: 'tenant', indexed: ['phoneHash', 'emailHash', 'segment', 'status'] },
  coupon: { scope: 'tenant', indexed: ['code', 'status', 'type'] },
  redemption: { scope: 'tenant', indexed: ['couponId', 'customerId', 'orderId'] },
  referral: { scope: 'tenant', indexed: ['referrerId', 'refereeId', 'status'] },
  wa_template: { scope: 'tenant', indexed: ['name', 'status'] },
  notification: { scope: 'tenant', indexed: ['customerId', 'status', 'channel', 'template', 'messageId'] },
  feedback_case: { scope: 'outlet', indexed: ['status', 'category', 'assigneeId', 'orderId'] },
  // delivery
  rider: { scope: 'outlet', indexed: ['status', 'userId', 'available'] },
  delivery: { scope: 'outlet', indexed: ['status', 'orderId', 'riderId', 'businessDate'] },
  rider_settlement: { scope: 'outlet', indexed: ['riderId', 'status'] },
  // reservations and guest services
  reservation: { scope: 'outlet', indexed: ['status', 'date', 'customerId'] },
  waitlist: { scope: 'outlet', indexed: ['status'] },
  event_package: { scope: 'tenant', indexed: ['status'] },
  event_booking: { scope: 'outlet', indexed: ['status', 'date', 'packageId'] },
  parking_token: { scope: 'outlet', indexed: ['status', 'plate'] },
  play_session: { scope: 'outlet', indexed: ['status'] },
  // privacy and integrations
  dsr_request: { scope: 'tenant', indexed: ['status', 'type', 'customerId'] },
  webhook_delivery: { scope: 'tenant', indexed: ['status', 'endpointId', 'eventId'] },
  forecast_run: { scope: 'outlet', indexed: ['kind'] },
  ai_action: { scope: 'tenant', indexed: ['status', 'type'] },
};
