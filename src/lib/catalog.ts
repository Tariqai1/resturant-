type Result = [{error: unknown}, {error: unknown}];
const cache = new Map<string, {until:number, result:Promise<Result>}>();
export function invalidateCatalog(id:string) { cache.delete(id); }

export function catalog<T extends Result>(id:string, load:()=>Promise<T>):Promise<T> {
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.result as Promise<T>;
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const result = load();
  cache.set(id, {until: Date.now()+5000, result});
  const discard = () => {
    if (cache.get(id)?.result === result) cache.delete(id);
  };
  result.then(rows => { if (rows.some(row => row.error)) discard(); }, discard);
  return result;
}
