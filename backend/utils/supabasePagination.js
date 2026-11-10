const DEFAULT_PAGE_SIZE = 500;

/** Fetch every row from a Supabase query in bounded, ordered pages. */
export async function fetchAllPages(queryFactory, pageSize = DEFAULT_PAGE_SIZE) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new RangeError("Pagination page size must be a positive integer.");
  }
  const rows = [];

  for (let from = 0; ; ) {
    const { data, error } = await queryFactory().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    if (!Array.isArray(data)) {
      return { data: null, error: new Error("Invalid pagination response.") };
    }
    if (data.length === 0) return { data: rows, error: null };

    rows.push(...data);
    // The API may cap responses below our requested size. Advance by the
    // actual rows received and stop only when the next page is empty.
    from += data.length;
  }
}
