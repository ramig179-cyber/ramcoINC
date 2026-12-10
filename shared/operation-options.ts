export const exceptionCodes = ['customer_unavailable', 'address_issue', 'access_issue', 'refused', 'damaged', 'missing', 'delayed', 'other'] as const
export const chargeKinds = ['waiting', 'stairs', 'additional_item', 'failed_delivery', 'return', 'exchange', 'oversized',
  'distance', 'storage', 'warehouse_handling', 'other'] as const
export const warehouseModes = ['receive', 'putaway', 'transfer', 'load', 'receive_return', 'damage', 'missing'] as const
export const outcomes = ['delivered', 'partial', 'failed'] as const
export const correctionStatuses = ['accepted', 'scheduled', 'out_for_delivery', ...outcomes] as const
