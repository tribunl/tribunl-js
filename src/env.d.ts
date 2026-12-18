// Minimal ambient declarations for the host globals this SDK uses.
// Declaring them here keeps the published types free of any DOM or
// Node type package, so consumers need no extra type setup. Every
// global named here exists in Node 18+ and in modern browsers.
declare function setTimeout(handler: () => void, timeout?: number): unknown;
declare function clearTimeout(handle: unknown): void;
