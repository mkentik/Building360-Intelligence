import type { Book } from "./book";
import { DomainError } from "./errors";
import type { Action } from "./permissions";

/** Base for feature modules: state lives inside the Book (so backup, restore and transactions include it). */
export abstract class Module<S extends object> {
  constructor(protected readonly book: Book, private readonly key: string, private readonly init: () => S) {}
  protected get st(): S {
    return this.book.ext<S>(this.key, this.init);
  }
  protected need(userId: string, action: Action, entity?: string, unit?: string): void {
    this.book.authorize(userId, action, entity, unit);
  }
  protected done(userId: string, action: string, entity?: string, detail?: Record<string, string | number>): void {
    this.book.audit(userId, action, entity, detail);
    this.book.touch();
  }
  protected id(prefix: string): string {
    return this.book.newId(prefix);
  }
  protected now(): string {
    return this.book.nowIso();
  }
  protected today(): string {
    return this.book.todayIso();
  }
}

export const req = (cond: unknown, code: string, message: string): void => {
  if (!cond) throw new DomainError(code, message);
};
export const text = (s: unknown, field: string, max = 2000): string => {
  if (typeof s !== "string" || !s.trim()) throw new DomainError("REQUIRED", `${field} is required`);
  if (s.length > max) throw new DomainError("TOO_LONG", `${field} is longer than ${max} characters`);
  // Strip control characters (except newline and tab) from untrusted text.
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
};
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
