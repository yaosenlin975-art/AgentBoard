export function oklchToLinearSrgb(L: number, C: number, H: number): [number, number, number];
export function luminance(L: number, C: number, H: number): number;
export function contrast(fg: [number, number, number], bg: [number, number, number]): number;
export function readThemeColors(): Record<string, [number, number, number]>;
export function checkContrast(colors: Record<string, [number, number, number]>): void;
