import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { detectImageType, loadAiImages, MAX_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES } from './ai-images';
import { imageVariants } from '../data/image-variants';
import { sitePictures } from '../data/site-pictures';

const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x01]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const HTML = new TextEncoder().encode('<!doctype html><html><body>nope</body></html>');

const SITE_SRC = sitePictures.find(([src]) => Object.hasOwn(imageVariants, src))?.[0] ?? sitePictures[0][0];
const UPLOAD_SRC = '/media/uploads/12345678-1234-1234-1234-123456789abc-1024.jpg';

describe('detectImageType', () => {
  it('recognizes JPEG, PNG, and WebP signatures and rejects GIF or disguised HTML', () => {
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(WEBP)).toBe('image/webp');
    expect(detectImageType(GIF)).toBeNull();
    expect(detectImageType(HTML)).toBeNull();
  });
});

describe('loadAiImages', () => {
  beforeEach(() => {
    Reflect.deleteProperty(env, 'MEDIA');
    Reflect.deleteProperty(env, 'ASSETS');
  });
  afterEach(() => {
    Reflect.deleteProperty(env, 'MEDIA');
    Reflect.deleteProperty(env, 'ASSETS');
    vi.restoreAllMocks();
  });

  it('reads small uploaded WebP variants from MEDIA and skips oversized objects before buffering', async () => {
    const requested: string[] = [];
    const oversizedBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
    Object.assign(env, {
      MEDIA: {
        get: (key: string) => {
          requested.push(key);
          if (key.endsWith('480.webp')) return Promise.resolve({ size: MAX_IMAGE_BYTES + 1, arrayBuffer: oversizedBuffer });
          return Promise.resolve({ size: JPEG.byteLength, arrayBuffer: () => Promise.resolve(JPEG.slice().buffer) });
        },
      },
    });
    const loaded = await loadAiImages([{ id: 'img.up', where: 'Photo', src: UPLOAD_SRC }], 'https://www.safeharbours.ca');
    expect(requested).toEqual([
      'uploads/12345678-1234-1234-1234-123456789abc-480.webp',
      'uploads/12345678-1234-1234-1234-123456789abc-480.jpg',
    ]);
    expect(oversizedBuffer).not.toHaveBeenCalled();
    expect(loaded).toEqual([{ id: 'img.up', mediaType: 'image/jpeg', data: btoa(String.fromCharCode(...JPEG)) }]);
  });

  it('rejects disguised HTML and oversized content-length responses from ASSETS, and falls back to the real file', async () => {
    const badBuffer = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
    const calls: string[] = [];
    Object.assign(env, {
      ASSETS: {
        fetch: (url: URL) => {
          calls.push(url.pathname);
          if (url.pathname.endsWith('.webp')) {
            return Promise.resolve(new Response(HTML, { status: 200, headers: { 'content-type': 'image/webp' } }));
          }
          return Promise.resolve(new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg', 'content-length': String(JPEG.byteLength) } }));
        },
      },
    });
    const loaded = await loadAiImages([{ id: 'img.site', where: 'Photo', src: SITE_SRC }], 'https://www.safeharbours.ca');
    expect(calls[0]).toMatch(/\.webp$/);
    expect(calls[1]).toBe(SITE_SRC);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].mediaType).toBe('image/jpeg');

    Object.assign(env, {
      ASSETS: {
        fetch: () => Promise.resolve({
          ok: true,
          headers: new Headers({ 'content-length': String(MAX_IMAGE_BYTES + 1) }),
          arrayBuffer: badBuffer,
        }),
      },
    });
    expect(await loadAiImages([{ id: 'img.big', where: 'Big', src: SITE_SRC }], 'https://www.safeharbours.ca')).toEqual([]);
    expect(badBuffer).not.toHaveBeenCalled();
  });

  it('enforces the total byte budget across attached images', async () => {
    const bigJpeg = new Uint8Array(1_300_000);
    bigJpeg.set(JPEG, 0);
    Object.assign(env, {
      ASSETS: {
        fetch: () => Promise.resolve(new Response(bigJpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } })),
      },
    });
    const images = Array.from({ length: 6 }, (_, i) => ({ id: `img.${i}`, where: `P${i}`, src: SITE_SRC }));
    const loaded = await loadAiImages(images, 'https://www.safeharbours.ca');
    expect(loaded.length).toBe(Math.floor(MAX_TOTAL_IMAGE_BYTES / bigJpeg.byteLength));
  });
});
