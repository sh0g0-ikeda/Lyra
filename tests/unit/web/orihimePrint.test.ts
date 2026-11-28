import { describe, expect, it } from 'vitest';
import { createOrihimePrintHtml, OrihimePrintInputError } from '../../../apps/web/src/orihime/print.js';

describe('Orihime exhibition printing', () => {
  const images = ['https://images.example.test/1.png','https://images.example.test/2.png','https://images.example.test/3.png','https://images.example.test/4.png'];
  it('漫画4ページと脚本全文を安全にA4両面へ配置する', () => {
    const html = createOrihimePrintHtml({title:'作品',script:'脚本\n全文',imageUrls:images});
    expect(html).toContain('@page { size: A4; margin: 10mm; }');
    expect(html).toContain('grid-template-columns:repeat(2,minmax(0,1fr))');
    expect(html.indexOf(images[0]!)).toBeLessThan(html.indexOf(images[3]!));
    expect(html).toContain('white-space:pre-wrap');
  });
  it('4ページ以外の印刷を拒否する', () => {
    expect(()=>createOrihimePrintHtml({title:'x',script:'y',imageUrls:images.slice(0,3)})).toThrow(OrihimePrintInputError);
    expect(()=>createOrihimePrintHtml({title:'x',script:'y',imageUrls:['javascript:alert(1)',...images.slice(1)]})).toThrow(OrihimePrintInputError);
  });
});
