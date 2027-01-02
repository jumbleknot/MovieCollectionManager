// Item #1384: read every page of a forge list, each row once.
//
// The forge ignores `page` and `limit` on GET /issues/{n}/comments and answers every comment each time (measured
// 2027-01-01, docs/runbooks/ci-diagnostics.md). A loop that stops only on a short page then adds the whole list once
// per page. This one stops when a page adds nothing new, so it is right whether or not an endpoint pages.

/** What identifies a row: a comment, PR or label by id, a commit by sha, a PR file by name. */
const rowKey = (row) => row?.id ?? row?.sha ?? row?.filename ?? null;

/**
 * @param {(page: number) => Promise<object[]|null>} fetchPage  page 1, 2, … of at most `pageSize` rows
 * @returns {Promise<object[]>} every row once, in the order first seen
 */
export async function readAllPages(fetchPage, { maxPages = 50, pageSize = 50 } = {}) {
  const seen = new Set();
  const all = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = (await fetchPage(page)) ?? [];
    const fresh = batch.filter((row) => {
      const key = rowKey(row);
      if (key === null) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    all.push(...fresh);
    if (batch.length < pageSize || fresh.length === 0) break;
  }
  return all;
}
