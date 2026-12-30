"""Exercise the actual workflow matrix against the isolated runner's discovery."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
RUNNER = ['bun', '--no-env-file', 'apps/server/scripts/test-isolated.ts']


def run(*args, env=None):
    return subprocess.run(args, cwd=ROOT, text=True, capture_output=True, timeout=25, env=env)


class CiShardsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        yaml = run('bun', '--no-env-file', '-e',
                   'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file(".github/workflows/ci.yml").text())))')
        yaml.check_returncode()
        cls.jobs = json.loads(yaml.stdout)['jobs']

    def test_matrix_runs_the_full_suite_once_and_provisions_browser_fixtures(self):
        def listing(*args):
            result = run(*RUNNER, '--list', *args, 'tests', 'experiments')
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)

        all_files = listing()
        self.assertTrue(any(f.startswith('experiments/') for f in all_files))
        matrix = self.jobs['server']['strategy']['matrix']['shard']
        shards = {i: listing('--ci-shard', f'{i}/{len(matrix)}') for i in matrix}
        assigned = [f for files in shards.values() for f in files]
        self.assertCountEqual(assigned, all_files)
        self.assertEqual(len(set(assigned)), len(assigned))
        for name in ('account-model-browser-integration', 'custom-provider-panel-flow',
                     'provider-routing-panel', 'forwarded-host-auth-regression'):
            self.assertIn(f'tests/{name}.test.ts', shards[1])

    def test_invalid_partitions_and_missing_browser_tools_fail_closed(self):
        for spec in ('', '0/9', '3/2', '2/1', '1/0', '1/2junk'):
            with self.subTest(spec=spec):
                result = run(*RUNNER, '--list', '--ci-shard', spec, 'tests')
                self.assertNotEqual(result.returncode, 0)
        result = run(*RUNNER, '--ci-shard', '1/2', 'tests', env={'PATH': os.environ['PATH']})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('requires Chromium', result.stderr)

    def test_failed_file_is_named_and_fails_its_shard(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture = Path(tmp) / 'intentional-failure.test.ts'
            fixture.write_text('import {test, expect} from "bun:test"; test("red", () => expect(1).toBe(2));')
            result = run(*RUNNER, '--ci-shard', '2/2', 'tests/forwarded-host-auth-regression.test.ts', str(fixture))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Failed test files:', result.stderr)
            self.assertIn(fixture.name, result.stderr)
            self.assertIn('0 passed, 1 failed (1 total)', result.stdout)

    def test_required_check_rejects_failed_cancelled_or_skipped_dependencies(self):
        gate = self.jobs['test']
        self.assertEqual(set(gate['needs']), set(self.jobs) - {'test'})
        self.assertEqual(gate['if'], 'always()')
        step, = gate['steps']
        success = {k: 'success' for k in step['env']}
        self.assertEqual(run('bash', '-e', '-c', step['run'], env=success).returncode, 0)
        for name in success:
            for outcome in ('failure', 'cancelled', 'skipped', ''):
                with self.subTest(name=name, outcome=outcome):
                    result = run('bash', '-e', '-c', step['run'], env={**success, name: outcome})
                    self.assertNotEqual(result.returncode, 0)
