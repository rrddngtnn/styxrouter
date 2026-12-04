import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../src/main.css',import.meta.url),'utf8');
test('indigo surfaces keep distinct decorative, divider, and control borders',()=>{
 for(const value of ['--border-edge: #292C36','--border-divider: #252833','--border-control: #646B80','--border-edge: #D4DAE5','--border-divider: #DCE1EA','--border-control: #707A90']) expect(css).toContain(value);
 expect(css).toContain('--border: var(--border-control)');
 expect(css).toContain('--border-subtle: var(--border-divider)');
});
