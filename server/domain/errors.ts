// Every business-rule failure is a DomainError with a stable machine-readable
// code. The REST API turns it into a 4xx; the MCP server returns it as a tool
// error the model can read and act on ("ALLERGEN_CONFLICT: ...").
export type ErrorCode =
  | "NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_CITY"
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "CART_CONFLICT"
  | "EMPTY_CART"
  | "QUANTITY_LIMIT"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "HIGH_VALUE_ACK_REQUIRED"
  | "CANNOT_CANCEL"
  | "ORDER_ACTIVE"
  | "GROUP_CLOSED"
  | "NOT_GROUP_HOST";

const STATUS: Partial<Record<ErrorCode, number>> = {
  NOT_FOUND: 404, CART_CONFLICT: 409, CONFIRMATION_USED: 409, GROUP_CLOSED: 409, NOT_GROUP_HOST: 403, ORDER_ACTIVE: 409,
};

export class DomainError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.status = STATUS[code] ?? 422;
  }
  toJSON() {
    return { error: this.message, code: this.code, ...(this.details ? { details: this.details } : {}) };
  }
}
