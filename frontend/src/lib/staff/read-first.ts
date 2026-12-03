/** The API's largest page. */
const MOST = 100;

/**
 * The first `count` rows of a list, read in as many pages as that takes; undefined when
 * any page can't be read. For lists merged from several reads, which page as one.
 */
export async function readFirst<T>(
  read: (
    limit: number,
    offset: number,
  ) => Promise<{ items: T[]; total?: number | null } | undefined>,
  count: number,
): Promise<{ items: T[]; total: number } | undefined> {
  const first = await read(Math.min(MOST, count), 0);
  if (!first || typeof first.total !== "number") return undefined;
  const pages = Math.ceil(Math.min(count, first.total) / MOST);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, pages - 1) }, (_, index) => read(MOST, (index + 1) * MOST)),
  );
  if (rest.some((page) => !page)) return undefined;
  return { total: first.total, items: [first, ...rest].flatMap((page) => page!.items) };
}
