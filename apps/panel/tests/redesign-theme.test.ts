import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
const css=()=>readFileSync(new URL('../src/main.css',import.meta.url),'utf8');
test('semantic foundation supplies indigo accents and neutral light and dark surfaces',()=>{
 for(const value of ['#F5F6F8','#08090A','#4658B7','#5E6AD2','#E4E9FB','#232947']) expect(css()).toContain(value);
 for(const value of ['#E1A1A0','#8D3F4B']) expect(css()).not.toContain(value);
});
test('primary controls use deliberate foreground and all focusable families share focus',()=>{
 expect(css()).toContain('var(--on-primary)');expect(css()).toContain('outline-offset: 2px');
 expect(readFileSync(new URL('../src/lib/preferences.tsx',import.meta.url),'utf8')).toContain('accentColor="indigo" grayColor="slate"');
});
