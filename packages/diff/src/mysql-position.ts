// Keep the longest subsequence already in target order. A Fenwick tree
// finds the best prefix ending before each original position in O(n log n).
// A length bonus larger than the entire table settles ties in favor of
// keeping columns that have no other work, so a CHANGE can also move them.
export function stationaryColumns(
  original: string[],
  desired: string[],
  changed: Set<string>,
) {
  const positions = new Map(original.map((name, i) => [name, i + 1]));
  const best = new Int32Array(original.length + 1);
  const previous = new Int32Array(desired.length + 1);
  const score = new Float64Array(desired.length + 1);
  let longest = 0;
  desired.forEach((name, i) => {
    const position = positions.get(name);
    if (!position) return;
    let prior = 0;
    for (let k = position - 1; k; k -= k & -k)
      if (score[best[k]] > score[prior]) prior = best[k];
    const entry = i + 1;
    previous[entry] = prior;
    score[entry] = score[prior] + desired.length + (changed.has(name) ? 0 : 1);
    for (let k = position; k < best.length; k += k & -k)
      if (score[entry] > score[best[k]]) best[k] = entry;
    if (score[entry] > score[longest]) longest = entry;
  });
  const keep = new Set<string>();
  for (let k = longest; k; k = previous[k]) keep.add(desired[k - 1]);
  return keep;
}
