/** All domain failures carry a stable machine-readable code. Messages never include other tenants' data. */
export class DomainError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
  }
}
export class PermissionDenied extends DomainError {
  constructor(action: string) {
    super("PERMISSION_DENIED", `Not permitted: ${action}`);
    this.name = "PermissionDenied";
  }
}
