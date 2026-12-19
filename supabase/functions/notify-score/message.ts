// The text of a score notification, from the followed player's side when he is in the match.

export type Match = {
  id: string; label: string | null; round_name: string;
  p1: string | null; p2: string | null; games: [number, number][];
  status: "scheduled" | "live" | "done"; winner: 1 | 2 | null; court: string | null;
};

const same = (a: string | null, b: string | null) => !!a && !!b && a.trim() === b.trim();

export function matchSig(m: Match): string {
  return `${m.status}|${JSON.stringify(m.games || [])}|${m.winner ?? ""}`;
}

// Returns null when there is nothing worth announcing (a match back to "not started" with no score).
export function scoreMessage(m: Match, player: string | null): { title: string; body: string } | null {
  const games = Array.isArray(m.games) ? m.games : [];
  if (m.status === "scheduled" && games.length === 0) return null;

  const side = same(m.p2, player) ? 2 : 1; // his side, or player 1 when he isn't playing
  const me = (side === 1 ? m.p1 : m.p2) || "To be decided";
  const them = (side === 1 ? m.p2 : m.p1) || "to be decided";
  const mine = (g: [number, number]) => Number(g[side - 1]);
  const theirs = (g: [number, number]) => Number(g[2 - side]);
  const where = m.label || m.round_name;
  const star = same(me, player) ? "\u2B50 " : "";

  if (m.status === "done") {
    let a = 0; let b = 0;
    for (const g of games) { if (mine(g) > theirs(g)) a++; else if (theirs(g) > mine(g)) b++; }
    const won = m.winner ? m.winner === side : a > b;
    const scores = games.map((g) => `${mine(g)}-${theirs(g)}`).join(", ");
    return {
      title: `${star}${me} ${won ? "won" : "lost"} ${Math.max(a, b)}-${Math.min(a, b)} vs ${them}`,
      body: [scores, where].filter(Boolean).join(" \u00b7 "),
    };
  }

  if (games.length === 0) {
    return { title: `${star}${me} vs ${them} has started`, body: [where, m.court].filter(Boolean).join(" \u00b7 ") };
  }
  const g = games[games.length - 1];
  const earlier = games.slice(0, -1).map((x) => `${mine(x)}-${theirs(x)}`).join(", ");
  return {
    title: `${star}${me} ${mine(g)}-${theirs(g)} vs ${them}, game ${games.length}`,
    body: [earlier ? `Earlier games ${earlier}` : null, where, m.court].filter(Boolean).join(" \u00b7 "),
  };
}
