/** 固定种子的确定性伪随机数生成器。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 字符串/数值数组的稳定 FNV-1a 哈希，用于确定性自检。 */
export function fnv1aHash(values: ArrayLike<number> | string): string {
  let hash = 0x811c9dc5;
  const length = typeof values === 'string' ? values.length : values.length;
  for (let i = 0; i < length; i++) {
    const code = typeof values === 'string' ? values.charCodeAt(i) : Math.round(values[i] * 100000);
    hash ^= code & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (code >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (code >>> 16) & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (code >>> 24) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function hashMetricsSeries(series: ArrayLike<number>[]): string {
  const flat: number[] = [];
  for (const arr of series) {
    for (let i = 0; i < arr.length; i++) flat.push(arr[i]);
  }
  return fnv1aHash(flat);
}
