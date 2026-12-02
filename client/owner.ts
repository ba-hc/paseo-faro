import { useEffect, useState } from "react";

/**
 * One owner per key among the copies of a component that are mounted at once. Paseo refuses a
 * second header button with the same id, and that refusal takes the whole sidebar row down, so the
 * hosts that register buttons let only their first copy do it. When the owner unmounts, the next
 * copy in line takes over.
 */
type Claim = { owner: symbol | null; line: Array<{ me: symbol; take: () => void }> };

// Per copy of the plugin, on purpose: the app loads one Faro per connected host in the same window,
// and each copy registers the buttons for its own host's workspaces.
const all = new Map<string, Claim>();
const claims = (): Map<string, Claim> => all;

export function useSoleOwner(key: string): boolean {
  const [me] = useState(() => Symbol(key));
  const [owns, setOwns] = useState(false);
  useEffect(() => {
    const map = claims();
    const claim = map.get(key) ?? { owner: null, line: [] };
    map.set(key, claim);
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
