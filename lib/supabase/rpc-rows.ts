import type { PostgrestError } from "@supabase/supabase-js";

/**
 * The rows of a database function that returns a set. The Supabase client has no generated types here (the functions are
 * untyped), and newer versions refuse `.returns<Row[]>()` on such a call, so the rows are typed where they are read.
 */
export async function rpcRows<Row>(
  call: PromiseLike<{ data: unknown; error: PostgrestError | null }>,
): Promise<{ data: Row[] | null; error: PostgrestError | null }> {
  const { data, error } = await call;
  return { data: (data as Row[] | null) ?? null, error };
}

/** The single value (a JSON object, a number, ...) a database function returns; typed where it is read. */
export async function rpcValue<Value>(
  call: PromiseLike<{ data: unknown; error: PostgrestError | null }>,
): Promise<{ data: Value | null; error: PostgrestError | null }> {
  const { data, error } = await call;
  return { data: (data as Value | null) ?? null, error };
}
