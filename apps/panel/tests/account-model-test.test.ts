import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
test('account rows offer a separate model inference dialog', () => {
 const page=readFileSync(join(import.meta.dir,'../src/pages/Providers.tsx'),'utf8');
 expect(page).toContain('AccountModelTest');
 const component=readFileSync(join(import.meta.dir,'../src/components/AccountModelTest.tsx'),'utf8');
 expect(component).toContain('connectionId: account.id');
 expect(component).toContain('Test Model');
 expect(component).toContain('observedAt');
 expect(component).toContain('?connectionId=');
 expect(component).toContain('Inventory unknown');
 expect(component).toContain('HTTP');
 expect(component).toContain('t("Selected")');
 expect(component).toContain('t("Model")}: {result.model}');
});
test('account rows expose cached model availability without automatic discovery', () => {
 const page=readFileSync(join(import.meta.dir,'../src/pages/Providers.tsx'),'utf8');
 const component=readFileSync(join(import.meta.dir,'../src/components/AccountAvailability.tsx'),'utf8');
 expect(page).toContain('AccountAvailability');
 expect(component).toContain('model-availability');
 expect(component).toContain('Refresh catalog');
 expect(component).toContain('modelDiscoveryEligible');
});
