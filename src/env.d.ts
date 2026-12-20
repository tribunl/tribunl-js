// Minimal ambient declarations for the host globals this SDK uses.
// Declaring them here keeps the published types free of any DOM or
// Node type package, so consumers need no extra type setup. Every
// global named here exists in Node 18+ and in modern browsers.
declare function setTimeout(handler: () => void, timeout?: number): unknown;
declare function clearTimeout(handle: unknown): void;

// WebCrypto and encoding globals used by the x402 verdict token
// helpers. All exist in Node 18+ and modern browsers.
declare const crypto: {
  getRandomValues(array: Uint8Array): Uint8Array;
  subtle: {
    importKey(
      format: string,
      keyData: unknown,
      algorithm: unknown,
      extractable: boolean,
      usages: string[],
    ): Promise<unknown>;
    sign(
      algorithm: unknown,
      key: unknown,
      data: Uint8Array,
    ): Promise<ArrayBuffer>;
    verify(
      algorithm: unknown,
      key: unknown,
      signature: Uint8Array,
      data: Uint8Array,
    ): Promise<boolean>;
    generateKey(
      algorithm: unknown,
      extractable: boolean,
      usages: string[],
    ): Promise<{ publicKey: unknown; privateKey: unknown }>;
    exportKey(format: string, key: unknown): Promise<JsonWebKey>;
  };
};
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare class TextDecoder {
  decode(input?: Uint8Array): string;
}
declare function btoa(data: string): string;
declare function atob(data: string): string;
interface JsonWebKey {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  [key: string]: unknown;
}
type CryptoKey = unknown;
interface Headers {
  get(name: string): string | null;
}
declare const Headers: { prototype: Headers };
interface Response {
  status: number;
  headers: Headers;
  text(): Promise<string>;
}
