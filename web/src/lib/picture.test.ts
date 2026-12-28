import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { imageVariants } from '../data/image-variants';
import { sitePictures } from '../data/site-pictures';
import { background, bgImageSet, isSitePicture, pictureImg, STANDARD_PICTURES, uploadedPicture, uploadWidths } from './picture';
import { webPath } from './seed-rows';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const UP = `/media/uploads/${ID}-1200.jpg`;

describe('picture addresses', () => {
  it('knows an uploaded picture, and nothing else, by its address', () => {
    expect(uploadedPicture(UP)).toEqual({ id: ID, w: 1200 });
    for (const src of ['', '/assets/uploads/a.jpg', `/media/uploads/${ID}-1200.webp`, `https://x.example${UP}`, `${UP}?x`, '/media/uploads/../private/last-jobs.json', `/media/uploads/${ID}.jpg`]) expect(uploadedPicture(src), src).toBeNull();
  });

  it('gives an uploaded picture every size it is stored in, and no other', () => {
    expect(uploadWidths(1200)).toEqual([480, 768, 1024, 1200]);
    expect(uploadWidths(480)).toEqual([480]);
    expect(uploadWidths(2400)).toEqual([480, 768, 1024, 1536, 2400]);
    expect(pictureImg(UP, 1200, 800, 'A boat')).toEqual({
      w: 1200, h: 800, jpg: UP, alt: 'A boat',
      webpset: [480, 768, 1024, 1200].map((w) => `/media/uploads/${ID}-${w}.webp ${w}w`).join(', '),
      jpgset: [480, 768, 1024, 1200].map((w) => `/media/uploads/${ID}-${w}.jpg ${w}w`).join(', '),
    });
  });

  it('draws a chosen background in its best size, and an older one as it is stored', () => {
    expect(background(`url('${UP}')`)).toBe(`image-set(url("/media/uploads/${ID}-1200.webp") type("image/webp"), url("/media/uploads/${ID}-1200.jpg") type("image/jpeg"))`);
    // Never smaller than the place it fills, when there is a size that is not.
    for (const [w, max, pick] of [[1200, 800, 1024], [2400, 1920, 2400], [1600, 1920, 1600], [2000, 1500, 1536]]) expect(bgImageSet(`/media/uploads/${ID}-${w}.jpg`, max)).toContain(`${ID}-${pick}.webp`);
    expect(background("url('/assets/uploads/2024/10/Hero-Section-scaled.jpg')")).toContain('/assets/uploads/2024/10/Hero-Section-scaled-1920.avif');
    for (const css of ['', "image-set(url('/a.avif') type('image/avif'))", "url('//evil.example/x.jpg')"]) expect(background(css)).toBe(css);
  });

  it('lists only pictures, and sizes of them, that are really there', () => {
    expect(sitePictures.length).toBeGreaterThan(50);
    for (const [src] of sitePictures) expect(existsSync(webPath(`public${src}`)), src).toBe(true);
    for (const src of Object.values(STANDARD_PICTURES).map((s) => s.src)) {
      expect(isSitePicture(src), src).toBe(true);
      const img = pictureImg(src);
      expect(Number(img.h)).toBeGreaterThan(0);
      for (const w of imageVariants[src]) for (const type of ['avif', 'webp']) expect(existsSync(webPath(`public${src.replace(/\.\w+$/, '')}-${w}.${type}`))).toBe(true);
    }
  });
});
