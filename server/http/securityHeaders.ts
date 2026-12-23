// Browser protections sent with every page and reply. Vercel's CDN can answer without
// reaching Express, so vercel.json repeats this list; tests/security.test.ts keeps them equal.
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'", // no inline scripts: injected markup can't run code
    "style-src 'self' 'unsafe-inline'", // React and the map set inline styles
    "img-src 'self' data: https://tile.openstreetmap.org",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin", // OpenStreetMap needs to see which site asks for tiles
  "Permissions-Policy": "camera=(), payment=(), microphone=(self), geolocation=(self)",
};
