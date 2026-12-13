import { palettes, type Variant } from './palette.ts';

// Shared geometry for the relay favicon, desktop artwork and adaptive Android icon.
const roundedRect = (x: number, y: number, width: number, height: number, radius: number) =>
  `M${x + radius},${y} H${x + width - radius} Q${x + width},${y} ${x + width},${y + radius} V${y + height - radius} Q${x + width},${y + height} ${x + width - radius},${y + height} H${x + radius} Q${x},${y + height} ${x},${y + height - radius} V${y + radius} Q${x},${y} ${x + radius},${y} Z`;
const circle = (x: number, y: number, radius: number) =>
  `M${x - radius},${y} A${radius},${radius} 0 1,0 ${x + radius},${y} A${radius},${radius} 0 1,0 ${x - radius},${y} Z`;

export const wings = [
  {
    body: 'M106,168 H368 C386,168 398,180 402,198 L403,204 H118 C110,204 104,198 104,190 V176 C104,171 105,168 106,168 Z',
    details: [
      'M141,174 L126,184 Q123,186 123,188 Q123,190 126,192 L141,202 L146,195 L136,188 L146,181 Z',
      'M155,174 L170,184 Q173,186 173,188 Q173,190 170,192 L155,202 L150,195 L160,188 L150,181 Z',
      'M184,168 H194 V204 H184 Z',
      roundedRect(210, 181, 150, 10, 5),
    ],
  },
  {
    body: 'M150,214 H405 L411,254 H160 C153,254 148,249 148,242 V220 C148,216 149,214 150,214 Z',
    details: [
      roundedRect(170, 229, 144, 10, 5),
      'M329,214 H339 V254 H329 Z',
      'M355,221 L371,231 Q374,234 371,237 L355,247 L350,240 L360,234 L350,228 Z',
      roundedRect(376, 238, 16, 8, 4),
    ],
  },
  {
    body: 'M188,264 H413 L419,302 H198 C191,302 186,297 186,290 V270 C186,266 187,264 188,264 Z',
    details: [
      roundedRect(206, 278, 88, 10, 5),
      'M306,264 H316 V302 H306 Z',
      roundedRect(331, 278, 64, 10, 5),
    ],
  },
  {
    body: 'M226,312 H420 L430,374 C431,381 423,385 417,380 C397,362 374,354 342,354 H236 C229,354 224,349 224,342 V318 C224,314 225,312 226,312 Z',
    details: [
      'M244,329 H270 C281,329 284,318 299,318 H317 V326 H300 C293,326 290,330 286,333 H354 V341 H244 Z',
      circle(326, 322, 5),
      circle(370, 335, 9),
    ],
  },
];
export const fragments = [
  [84, 164, 14, 14, 3], [104, 183, 18, 18, 4], [76, 207, 14, 14, 3],
  [121, 216, 16, 16, 3], [99, 241, 20, 20, 4], [135, 258, 14, 14, 3],
  [121, 282, 18, 18, 4], [155, 300, 14, 14, 3], [176, 320, 13, 13, 3],
].map(([x, y, w, h, r]) => roundedRect(x, y, w, h, r)).join(' ');

export function iconSvg(mode: Variant) {
  const { surface, accent, skill } = palettes[mode];
  const svgWings = wings.map(({ body, details }) =>
    `      <path d="${body}" fill="url(#wing-gradient)"/>\n${details.map((d) => `      <path d="${d}" fill="${surface}"/>`).join('\n')}`,
  ).join('\n');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="wing-gradient" gradientUnits="userSpaceOnUse" x1="80" y1="120" x2="420" y2="400">
      <stop offset="0" stop-color="${accent}"/>
      <stop offset="0.45" stop-color="${accent}"/>
      <stop offset="1" stop-color="${skill}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="${surface}"/>
  <g transform="translate(9 -22)">
    <g transform="rotate(18 256 256)">
${svgWings}
    </g>
    <path d="${fragments}" fill="url(#wing-gradient)"/>
  </g>
</svg>
`;
}
