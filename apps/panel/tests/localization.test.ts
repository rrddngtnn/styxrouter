import {expect,test} from 'bun:test';
import {translate} from '../src/lib/preferences-core.ts';
test('Indonesian catalog covers operational pages and interpolates without changing identifiers',()=>{
 expect(translate('id','Model Capabilities')).toBe('Kapabilitas Model');
 expect(translate('id','No matching requests')).toBe('Tidak ada permintaan yang cocok');
 expect(translate('id','Test failed ({0})',{0:429})).toBe('Pengujian gagal (429)');
 expect(translate('en','Test failed ({0})',{0:429})).toBe('Test failed (429)');
 expect(translate('id','codex/gpt-test')).toBe('codex/gpt-test');
});

test('model workflows have Indonesian labels and preserve dry-run identities', () => {
  for (const label of ['Effort aliases', 'Effort', 'Target model', 'Native model discovery', 'Model cooldowns (this process only)', 'Quota not provided', 'Catalog only; not proof of availability', 'Dry-run route']) {
    expect(translate('id', label)).not.toBe(label);
  }
  const result = translate('id', 'Dry-run winner for {0}: {1} → {2}', { 0: 'team', 1: 'vendor/model-max', 2: 'account-1' });
  expect(result).toBe('Pemenang simulasi untuk team: vendor/model-max → account-1');
});
