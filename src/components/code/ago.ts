/** How long ago, as short as a sidebar row allows: now, 7m, 2h, 3d, 5w. */
export function ago(ms: number) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h`;
  if (m < 7 * 24 * 60) return `${Math.floor(m / (24 * 60))}d`;
  return `${Math.floor(m / (7 * 24 * 60))}w`;
}
