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
] as const;
export type Action = (typeof ACTIONS)[number];

/** Deny by default: an action not listed for a role is not allowed. */
export const ROLE_ACTIONS: Readonly<Record<Role, readonly Action[]>> = {
  // No tenant finance access by default (PRODUCT.md). Only platform operation.
  platform_ops: ["platform:operate"],
  org_admin: ["building:configure", "member:manage", "ledger:read", "audit:read", "summary:read", "announcement:read"],
  manager: [
    "building:configure", "member:manage", "service:manage", "rule:approve", "expense:draft", "period:preview", "period:publish",
    "charge:reverse", "charge:adjust", "payment:record", "payment:reverse", "credit:apply",
    "statement:read:any", "receipt:read:any", "ledger:read", "audit:read", "summary:read", "announcement:read", "vote:cast",
  ],
  deputy: ["expense:draft", "period:preview", "statement:read:any", "summary:read", "announcement:read"],
  treasurer: [
    "expense:draft", "period:preview", "payment:record", "payment:reverse", "credit:apply",
    "statement:read:any", "receipt:read:any", "ledger:read", "summary:read", "announcement:read",
  ],
  auditor: ["statement:read:any", "receipt:read:any", "ledger:read", "audit:read", "summary:read"],
  owner: ["statement:read:own", "receipt:read:own", "announcement:read", "vote:cast"],
  tenant: ["statement:read:own", "receipt:read:own", "announcement:read"],
  contractor: ["workorder:read:assigned"],
  committee_voter: ["summary:read", "announcement:read", "vote:cast"],
};

/** Actions a manager may explicitly delegate (scoped, revocable). Never membership or rule approval. */
export const DELEGABLE: readonly Action[] = [
  "period:publish", "payment:record", "payment:reverse", "charge:adjust", "credit:apply", "statement:read:any", "receipt:read:any", "ledger:read",
];

/** Roles each granting role may assign. Nobody can grant platform_ops inside a tenant. */
export const GRANTABLE_BY: Readonly<Partial<Record<Role, readonly Role[]>>> = {
  org_admin: ["org_admin", "manager", "deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter"],
  manager: ["deputy", "treasurer", "auditor", "owner", "tenant", "contractor", "committee_voter"],
};
