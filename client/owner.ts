import { useEffect, useState } from "react";

/**
 * One owner per key among the copies of a component that are mounted at once. Paseo refuses a
 * second header button with the same id, and that refusal takes the whole sidebar row down, so the
 * hosts that register buttons let only their first copy do it. When the owner unmounts, the next
 * copy in line takes over.
 */
type Claim = { owner: symbol | null; line: Array<{ me: symbol; take: () => void }> };

const claims = (): Map<string, Claim> => {
  const g = globalThis as unknown as { __faroOwners?: Map<string, Claim> };
  return (g.__faroOwners ??= new Map());
};

export function useSoleOwner(key: string): boolean {
  const [me] = useState(() => Symbol(key));
  const [owns, setOwns] = useState(false);
  useEffect(() => {
    const all = claims();
    const claim = all.get(key) ?? { owner: null, line: [] };
    all.set(key, claim);
    const take = () => {
      claim.owner = me;
      setOwns(true);
    };
    if (claim.owner === null) take();
    else claim.line.push({ me, take });
    return () => {
      claim.line = claim.line.filter((w) => w.me !== me);
      if (claim.owner !== me) return;
      claim.owner = null;
      claim.line.shift()?.take();
    };
  }, [key, me]);
  return owns;
}
