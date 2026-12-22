export const ROLES = [
  "platform_ops", "org_admin", "manager", "deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter",
] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  "platform:operate",
  "building:configure", "member:manage", "service:manage", "rule:approve",
  "expense:draft", "period:preview", "period:publish", "charge:reverse", "charge:adjust",
  "payment:record", "payment:reverse", "credit:apply",
  "statement:read:any", "statement:read:own", "receipt:read:any", "receipt:read:own",
  "ledger:read", "audit:read", "summary:read", "announcement:read", "vote:cast", "workorder:read:assigned",
  // RC1 modules
  "fund:manage", "fund:approve", "fund:read", "project:manage", "refund:issue", "period:close", "bank:reconcile", "budget:manage",
  "arrangement:manage", "reminder:send", "report:read",
  "rotation:manage", "rotation:respond", "handover:sign",
  "occupancy:manage", "occupancy:read:own",
  "message:send", "channel:manage", "moderation:act", "announcement:publish", "incident:report", "incident:manage", "poll:create",
  "assembly:manage", "proxy:grant", "document:manage", "document:read", "document:read:own",
  "asset:manage", "asset:read", "workorder:manage", "workorder:update:assigned", "booking:create", "booking:manage",
  "vendor:manage", "rfq:manage", "quote:submit", "quote:read", "award:approve", "review:write",
  "ai:use", "automation:manage", "meter:manage", "meter:submit:own", "iot:manage",
  "org:portfolio", "staff:manage", "branding:manage", "apitoken:manage", "import:run", "export:run", "privacy:manage", "privacy:request:own",
  "subscription:manage", "usage:read", "backup:manage",
  "structure:manage", "structure:approve",
  "supplier:pay", "expense:approve",
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Plan features that gate an action. Core bookkeeping (charges, payments, statements, announcements) is never gated.
 * `Book.can` denies a gated action when the building's plan does not include the feature.
 */
export const ACTION_FEATURE: Readonly<Partial<Record<Action, string>>> = {
  "vendor:manage": "procurement", "rfq:manage": "procurement", "quote:submit": "procurement", "quote:read": "procurement", "award:approve": "procurement", "review:write": "procurement",
  "report:read": "reports", "bank:reconcile": "treasury",
  "meter:manage": "energy", "meter:submit:own": "energy", "iot:manage": "energy",
  "ai:use": "ai", "automation:manage": "automation",
  "org:portfolio": "portfolio", "branding:manage": "branding", "import:run": "bulk", "apitoken:manage": "api",
};

/** Deny by default: an action not listed for a role is not allowed. */
export const ROLE_ACTIONS: Readonly<Record<Role, readonly Action[]>> = {
  // No tenant finance access by default (PRODUCT.md). Only platform operation.
  platform_ops: ["platform:operate"],
  org_admin: [
    "building:configure", "member:manage", "ledger:read", "audit:read", "summary:read", "announcement:read",
    "fund:read", "report:read", "document:read", "asset:read", "quote:read", "org:portfolio", "staff:manage", "branding:manage",
    "apitoken:manage", "import:run", "export:run", "privacy:manage", "subscription:manage", "usage:read", "backup:manage", "rotation:manage",
    "structure:manage", "structure:approve", "expense:approve",
  ],
  manager: [
    "building:configure", "member:manage", "service:manage", "rule:approve", "expense:draft", "period:preview", "period:publish",
    "charge:reverse", "charge:adjust", "payment:record", "payment:reverse", "credit:apply", "supplier:pay", "expense:approve",
    "statement:read:any", "receipt:read:any", "ledger:read", "audit:read", "summary:read", "announcement:read", "vote:cast",
    "fund:manage", "fund:read", "project:manage", "refund:issue", "period:close", "bank:reconcile", "budget:manage", "arrangement:manage",
    "reminder:send", "report:read", "rotation:manage", "rotation:respond", "handover:sign", "occupancy:manage", "occupancy:read:own",
    "message:send", "channel:manage", "moderation:act", "announcement:publish", "incident:report", "incident:manage", "poll:create",
    "assembly:manage", "proxy:grant", "document:manage", "document:read", "asset:manage", "asset:read", "workorder:manage",
    "booking:create", "booking:manage", "vendor:manage", "rfq:manage", "quote:read", "review:write", "ai:use", "automation:manage",
    "meter:manage", "iot:manage", "import:run", "export:run", "privacy:manage", "usage:read", "backup:manage", "privacy:request:own",
    "structure:manage", "structure:approve",
  ],
  deputy: [
    "expense:draft", "period:preview", "statement:read:any", "summary:read", "announcement:read", "fund:read", "report:read",
    "rotation:respond", "handover:sign", "message:send", "incident:report", "incident:manage", "document:read", "asset:read",
    "workorder:manage", "booking:create", "quote:read", "occupancy:read:own", "privacy:request:own", "proxy:grant", "vote:cast",
  ],
  treasurer: [
    "expense:draft", "expense:approve", "period:preview", "supplier:pay", "payment:record", "payment:reverse", "credit:apply",
    "statement:read:any", "receipt:read:any", "ledger:read", "summary:read", "announcement:read",
    "fund:manage", "fund:read", "refund:issue", "bank:reconcile", "budget:manage", "arrangement:manage", "reminder:send", "report:read",
    "message:send", "document:read", "quote:read", "handover:sign", "rotation:respond", "occupancy:read:own", "privacy:request:own", "export:run",
  ],
  auditor: ["statement:read:any", "receipt:read:any", "ledger:read", "audit:read", "summary:read", "fund:read", "report:read", "document:read", "quote:read", "asset:read"],
  owner: [
    "statement:read:own", "receipt:read:own", "announcement:read", "vote:cast", "fund:read", "rotation:respond", "handover:sign",
    "occupancy:read:own", "message:send", "incident:report", "document:read:own", "asset:read", "booking:create", "proxy:grant",
    "meter:submit:own", "privacy:request:own", "review:write", "ai:use",
  ],
  tenant: [
    "statement:read:own", "receipt:read:own", "announcement:read", "occupancy:read:own", "message:send", "incident:report",
    "document:read:own", "booking:create", "meter:submit:own", "privacy:request:own", "ai:use",
  ],
  contractor: ["workorder:read:assigned", "workorder:update:assigned", "quote:submit", "message:send"],
  committee_voter: ["summary:read", "announcement:read", "vote:cast", "fund:read", "fund:approve", "award:approve", "report:read", "quote:read", "document:read", "message:send", "proxy:grant", "rotation:respond"],
};

/** Actions a manager may explicitly delegate (scoped, revocable). Never membership or rule approval. */
export const DELEGABLE: readonly Action[] = [
  "period:publish", "payment:record", "payment:reverse", "charge:adjust", "credit:apply", "statement:read:any", "receipt:read:any", "ledger:read",
  "fund:manage", "refund:issue", "bank:reconcile", "reminder:send", "workorder:manage", "announcement:publish", "incident:manage", "booking:manage",
];

/** Roles each granting role may assign. Nobody can grant platform_ops inside a tenant. */
export const GRANTABLE_BY: Readonly<Partial<Record<Role, readonly Role[]>>> = {
  org_admin: ["org_admin", "manager", "deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter"],
  manager: ["deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter"],
};
