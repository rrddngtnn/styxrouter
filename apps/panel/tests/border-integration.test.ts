import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
const read=(p:string)=>readFileSync(new URL('../src/'+p,import.meta.url),'utf8');
test('Classic Tools styles retain framed snippets, dividers and visible input boundaries',()=>{
 const css=read('pages/tools.css');
 expect(css).toMatch(/\.tools-snippet-card\s*\{[^}]*border: 1px solid var\(--border\)/);
 expect(css).toMatch(/\.tools-snippet-head\s*\{[^}]*border-bottom: 1px solid var\(--border\)/);
 expect(css).toMatch(/\.tools-field input[^}]*border: 1px solid var\(--border\)/);
});
test('shared confirmation owns decorative frame and resource edge without weakening actions',()=>{
 const css=read('components/confirmation.css');
 expect(css).toMatch(/\.styx-confirmation\.rt-DialogContent\s*\{[^}]*border:1px solid var\(--border-edge, var\(--border\)\)/);
 expect(css).toMatch(/\.styx-confirmation-resource\s*\{[^}]*border:1px solid var\(--border-edge, var\(--border\)\)/);
});
