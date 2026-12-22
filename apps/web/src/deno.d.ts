/** The two parts of the Edge Function runtime that supabase/functions uses. Only for the type check of the tests. */
declare const Deno: { env: { get(name: string): string | undefined }; serve(handler: (req: Request) => Response | Promise<Response>): void };
