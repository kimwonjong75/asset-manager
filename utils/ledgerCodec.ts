import { decodePortfolio, encodePortfolio } from './portfolioCodec';

export const bytesOf = (text: string) => new TextEncoder().encode(text).buffer;
export async function sha256(input: ArrayBuffer | string) {
  const bytes = typeof input === 'string' ? bytesOf(input) : input;
  const hash = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
}

/** Keep the exact wire representation for retries. Codecs can differ across browsers. */
export async function encodeLedger(text: string) {
  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') {
    return encodePortfolio(text);
  }
  const zipped = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(zipped).arrayBuffer());
  const chunks: string[] = [];
  for (let i=0; i<bytes.length; i+=8192) chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return 'AM3.' + btoa(chunks.join(''));
}
export async function decodeLedger(bytes: ArrayBuffer) {
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if (!text.startsWith('AM3.')) return decodePortfolio(text);
  const packed = Uint8Array.from(atob(text.slice(4)), ch => ch.charCodeAt(0));
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new TextDecoder('utf-8',{fatal:true}).decode(await new Response(stream).arrayBuffer());
}
