/** Consistent original 24px stroke icons. Inspired by semantic, motion-aware icon systems; no runtime dependency. */
const PATHS: Record<string, string> = {
  "home": "<path d=\"M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z\"/>",
  "queue": "<path d=\"M12 3v12m-5-5 5 5 5-5M4 18v3h16v-3\"/>",
  "library": "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"2\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"2\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"2\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"2\"/>",
  "browser": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/><circle cx=\"12\" cy=\"12\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M12 1v3m0 16v3M1 12h3m16 0h3\"/>",
  "youtube": "<rect x=\"2.5\" y=\"5\" width=\"19\" height=\"14\" rx=\"4\"/><path d=\"m10 9 5 3-5 3z\"/>",
  "social": "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"5\"/><circle cx=\"12\" cy=\"12\" r=\"4\"/><circle cx=\"17.5\" cy=\"6.5\" r=\"1\" fill=\"currentColor\" stroke=\"none\"/>",
  "insights": "<path d=\"M3 20V10m6 10V4m6 16v-8m6 8V7M2 20h20\"/>",
  "network": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M3 12h18M12 3a17 17 0 0 0 0 18M12 3a17 17 0 0 1 0 18\"/>",
  "telegram": "<path d=\"m21 3-7.5 18-3.4-7.2L3 10.5zM10.1 13.8 21 3\"/>",
  "automations": "<path d=\"M3 12a9 9 0 0 1 15.4-6.4L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.4 6.4L3 16m0 5v-5h5\"/><path d=\"M12 7v5l3 2\"/>",
  "tools": "<path d=\"M4 7h16M4 17h16M8 4v6M16 14v6\"/><circle cx=\"8\" cy=\"7\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/><circle cx=\"16\" cy=\"17\" r=\"2\" fill=\"currentColor\" stroke=\"none\"/>",
  "history": "<path d=\"M3 9A9 9 0 1 1 4 16M3 3v6h6\"/><path d=\"M12 7v5l4 2\"/>",
  "settings": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4\"/>",
  "focus": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M9 4v16\"/>",
  "refresh": "<path d=\"M20 7a8.5 8.5 0 0 0-15.5 1.5L3 11m0-7v7h7M4 17a8.5 8.5 0 0 0 15.5-1.5L21 13m0 7v-7h-7\"/>",
  "command": "<rect x=\"4\" y=\"4\" width=\"16\" height=\"16\" rx=\"4\"/><path d=\"M9 9h6v6H9z\"/>",
  "search": "<circle cx=\"10.5\" cy=\"10.5\" r=\"6\"/><path d=\"m15 15 5 5\"/>",
  "check": "<path d=\"m4 12 5 5L20 6\"/>",
  "arrow": "<path d=\"M5 12h14m-6-6 6 6-6 6\"/>",
  "spark": "<path d=\"m12 2 1.9 7.1L21 11l-7.1 1.9L12 20l-1.9-7.1L3 11l7.1-1.9zM19 17l.7 2.3L22 20l-2.3.7L19 23l-.7-2.3L16 20l2.3-.7z\"/>"
};
export function uiIcon(name: string, size = 20): string {
  const geometry = PATHS[name] || PATHS.command;
  const px = Math.min(32, Math.max(14, size));
  return `<svg aria-hidden="true" focusable="false" width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${geometry}</svg>`;
}
